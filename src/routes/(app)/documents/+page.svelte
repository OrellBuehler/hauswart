<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import ExternalLinkIcon from "@lucide/svelte/icons/external-link";
  import FileStackIcon from "@lucide/svelte/icons/file-stack";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SearchXIcon from "@lucide/svelte/icons/search-x";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import { onMount, tick, untrack } from "svelte";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { ExternalDocument } from "#lib/api/schemas/documents.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import FilterButton from "#lib/components/app/filter-button.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import ProviderPicker from "#lib/components/connections/provider-picker.svelte";
  import DocumentDetailSheet from "#lib/components/documents/document-detail-sheet.svelte";
  import DocumentDetails from "#lib/components/documents/document-details.svelte";
  import DocumentPreview from "#lib/components/documents/document-preview.svelte";
  import DocumentThumb from "#lib/components/documents/document-thumb.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Skeleton } from "#lib/components/ui/skeleton/index.js";
  import {
    integrationErrorMessage,
    pickerErrorMessage,
  } from "#lib/connections/errors.ts";
  import { documentLinkChanges } from "#lib/documents/changes.svelte.ts";
  import { DocumentDetail } from "#lib/documents/detail.svelte.ts";
  import { documentFacts, linkedPlaces } from "#lib/documents/labels.ts";
  import {
    detailsHidden,
    documentIdFrom,
    saveDetailsHidden,
  } from "#lib/documents/preview.ts";
  import { DocumentSystem } from "#lib/documents/system.svelte.ts";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const PAGE_SIZE = 25;
  /** From this width on the list and the preview fit side by side, and from the next one the details too. */
  const SPLIT_WIDTH = 880;
  const DETAILS_WIDTH = 1280;
  type LinkedFilter = "all" | "yes" | "no";

  const system = new DocumentSystem();
  $effect(() => system.start());
  const provider = $derived(system.provider);
  const integration = $derived(system.integration);

  let q = $state("");
  let tag = $state<number[]>([]);
  let correspondent = $state<number[]>([]);
  let linked = $state<LinkedFilter>("all");

  let items = $state.raw<ExternalDocument[]>([]);
  let nextCursor = $state<string | null>(null);
  let loading = $state(true);
  let loadingMore = $state(false);
  let loadError = $state<string | undefined>();
  let moreError = $state<string | undefined>();
  let sequence = 0;

  let width = $state(0);
  const split = $derived(width >= SPLIT_WIDTH && provider !== null);
  const roomy = $derived(width >= DETAILS_WIDTH);

  const addressed = $derived(page.url.searchParams.get("document"));
  let selectedId = $derived(documentIdFrom(addressed));
  const detail = new DocumentDetail();
  const selected = $derived(
    detail.value?.externalId === selectedId
      ? detail.value
      : items.find((item) => item.externalId === selectedId),
  );
  let sheetOpen = $state(false);
  let detailsOpen = $state(!detailsHidden());
  let list = $state<HTMLElement | undefined>();
  /** The first list scrolls to the document of the address; later ones start at the top. */
  let revealed = false;

  let filtersOpen = $state(false);
  const query = $derived(q.trim());
  const filterCount = $derived(
    tag.length + correspondent.length + (linked === "all" ? 0 : 1),
  );
  const filtered = $derived(query !== "" || filterCount > 0);
  const canUnlink = $derived(data.scopes.includes("write"));
  const canUnlinkPages = $derived(data.scopes.includes("docs:write"));

  const linkedOptions = $derived([
    { value: "all" as const, label: m.documents_linked_all() },
    { value: "yes" as const, label: m.documents_linked_yes() },
    { value: "no" as const, label: m.documents_linked_no() },
  ]);

  function filterQuery(cursor?: string) {
    return {
      ...(query ? { q: query } : {}),
      ...(tag[0] !== undefined ? { tag: tag[0] } : {}),
      ...(correspondent[0] !== undefined
        ? { correspondent: correspondent[0] }
        : {}),
      ...(linked !== "all"
        ? {
            linked: linked === "yes" ? ("true" as const) : ("false" as const),
          }
        : {}),
      ...(cursor ? { cursor } : {}),
      limit: PAGE_SIZE,
    };
  }

  async function search(ticket: number) {
    try {
      const found = await api.call(endpoints.documentsList, {
        query: filterQuery(),
      });
      if (ticket !== sequence) return;
      items = found.items;
      nextCursor = found.nextCursor;
      if (!revealed) {
        revealed = true;
        await tick();
        list
          ?.querySelector("[aria-current]")
          ?.scrollIntoView({ block: "center" });
      }
    } catch (err) {
      if (ticket !== sequence) return;
      items = [];
      nextCursor = null;
      loadError = pickerErrorMessage(err, provider ?? "paperless");
    } finally {
      if (ticket === sequence) loading = false;
    }
  }

  $effect(() => {
    if (!provider) return;
    const text = query;
    void tag;
    void correspondent;
    void linked;
    void documentLinkChanges.version;
    const ticket = ++sequence;
    loading = true;
    loadError = undefined;
    moreError = undefined;
    const handle = setTimeout(
      () => void untrack(() => search(ticket)),
      text === "" ? 0 : 300,
    );
    return () => clearTimeout(handle);
  });

  function retry() {
    const ticket = ++sequence;
    loading = true;
    loadError = undefined;
    moreError = undefined;
    void search(ticket);
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    const ticket = sequence;
    loadingMore = true;
    moreError = undefined;
    try {
      const more = await api.call(endpoints.documentsList, {
        query: filterQuery(nextCursor),
      });
      if (ticket !== sequence) return;
      items = [...items, ...more.items];
      nextCursor = more.nextCursor;
    } catch (err) {
      if (ticket !== sequence) return;
      moreError = pickerErrorMessage(err, provider ?? "paperless");
    } finally {
      loadingMore = false;
    }
  }

  function reset() {
    q = "";
    tag = [];
    correspondent = [];
    linked = "all";
  }

  /** Beside the preview the address names the document, so a reload and Back show it again. */
  function select(document: ExternalDocument) {
    selectedId = document.externalId;
    if (split) {
      void goto(resolve(`documents?document=${document.externalId}`), {
        replace: true,
        reset: false,
      });
    } else {
      sheetOpen = true;
    }
  }

  $effect(() => {
    const first = items[0];
    if (split && selectedId === undefined && first) {
      untrack(() => select(first));
    }
  });

  $effect(() => {
    const [kind, id] = [provider, selectedId];
    if (!kind || id === undefined || !(split || sheetOpen)) return;
    void untrack(() => detail.load(kind, id));
  });

  onMount(() => {
    if (!split && selectedId !== undefined) sheetOpen = true;
  });

  function onRowKey(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (!split || (event.key !== "ArrowDown" && event.key !== "ArrowUp"))
      return;
    const row = event.currentTarget.closest("li");
    const next =
      event.key === "ArrowDown"
        ? row?.nextElementSibling
        : row?.previousElementSibling;
    const button = next?.querySelector("button");
    if (!button) return;
    event.preventDefault();
    button.focus();
    button.click();
  }

  function toggleDetails() {
    if (!roomy) {
      sheetOpen = true;
      return;
    }
    detailsOpen = !detailsOpen;
    saveDetailsHidden(!detailsOpen);
  }

  function warranty(document: ExternalDocument): string | null {
    const until = document.warrantyExtendedUntil ?? document.warrantyUntil;
    return until
      ? m.document_suggestion_warranty({ date: formatDay(until) })
      : null;
  }
</script>

<svelte:head>
  <title>{m.nav_documents()} · {m.app_name()}</title>
</svelte:head>

<div bind:clientWidth={width}>
  <div
    class={split
      ? "flex h-[calc(100dvh-3rem)]"
      : "mx-auto w-full max-w-5xl md:p-8"}
  >
    <div
      class={split
        ? "flex w-[clamp(22rem,28%,30rem)] shrink-0 flex-col border-e"
        : "flex flex-col gap-6"}
    >
      {#if !split}
        <PageHeader
          title={m.nav_documents()}
          keepDescription
          description={m.documents_description()}
        />
      {/if}

      {#if provider === undefined}
        <div
          role="status"
          aria-label={m.common_loading()}
          class={["flex flex-col gap-3", split && "p-4"]}
        >
          <Skeleton class="h-10 w-full rounded-md" />
          <Skeleton class="h-40 w-full rounded-xl" />
        </div>
      {:else if provider === null}
        <EmptyState
          icon={FileStackIcon}
          title={m.documents_not_connected_title()}
          description={m.documents_not_connected_body()}
        >
          {#snippet actions()}
            <Button href={resolve("settings/integrations")}>
              {m.documents_to_integrations()}
            </Button>
          {/snippet}
        </EmptyState>
      {:else}
        <div class={split ? "flex flex-col gap-3 border-b p-4" : "contents"}>
          {#if split}
            <h1 class="sr-only">{m.nav_documents()}</h1>
          {/if}
          {#if integration?.status === "error"}
            <Alert.Root variant="destructive" class="border-destructive/40">
              <TriangleAlertIcon />
              <Alert.Title>{m.integration_error_title()}</Alert.Title>
              <Alert.Description class="text-pretty">
                {m.documents_connection_error()}
                {integrationErrorMessage(integration.lastError, provider)}
                <a
                  href={resolve("settings/integrations")}
                  class="mt-1 block underline underline-offset-2"
                >
                  {m.documents_to_integrations()}
                </a>
              </Alert.Description>
            </Alert.Root>
          {/if}
          <section
            class="flex flex-col gap-3"
            aria-label={m.documents_filters()}
          >
            <div class="flex flex-col gap-2">
              <div class="flex gap-2">
                <div class="relative min-w-0 flex-1">
                  <SearchIcon
                    class="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <Input
                    type="search"
                    class="h-10 ps-9 pointer-coarse:h-11"
                    placeholder={m.documents_search_placeholder()}
                    aria-label={m.documents_search()}
                    autocomplete="off"
                    autocapitalize="none"
                    spellcheck={false}
                    bind:value={q}
                  />
                </div>
                <FilterButton
                  bind:open={filtersOpen}
                  count={filterCount}
                  controls="document-filters"
                />
              </div>
              <p class="text-muted-foreground text-xs text-pretty">
                {query
                  ? m.document_link_search_live()
                  : m.document_link_search_hint()}
              </p>
            </div>

            {#if filtersOpen}
              <div
                id="document-filters"
                class={[
                  "bg-card shadow-card grid grid-cols-1 gap-4 rounded-xl border p-4",
                  !split && "sm:grid-cols-2",
                ]}
              >
                <div class="flex min-w-0 flex-col gap-1.5">
                  <Label for="documents-tag">{m.documents_filter_tag()}</Label>
                  <ProviderPicker
                    id="documents-tag"
                    kind={provider}
                    source="tags"
                    max={1}
                    bind:value={tag}
                    placeholder={m.documents_filter_tag_any()}
                    searchPlaceholder={m.integration_paperless_search_tags()}
                  />
                </div>
                <div class="flex min-w-0 flex-col gap-1.5">
                  <Label for="documents-correspondent">
                    {m.documents_filter_correspondent()}
                  </Label>
                  <ProviderPicker
                    id="documents-correspondent"
                    kind={provider}
                    source="correspondents"
                    max={1}
                    bind:value={correspondent}
                    placeholder={m.documents_filter_correspondent_any()}
                    searchPlaceholder={m.integration_paperless_search_correspondents()}
                  />
                </div>
                <div
                  role="group"
                  aria-label={m.documents_filter_linked()}
                  class="flex flex-wrap gap-1.5 sm:col-span-full"
                >
                  {#each linkedOptions as option (option.value)}
                    {@const on = linked === option.value}
                    <button
                      type="button"
                      class={cn(
                        "focus-visible:ring-ring/50 inline-flex h-10 items-center rounded-md border px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px]",
                        on
                          ? "bg-brand text-brand-foreground border-transparent"
                          : "bg-background hover:bg-accent dark:bg-input/30",
                      )}
                      aria-pressed={on}
                      onclick={() => (linked = option.value)}
                    >
                      {option.label}
                    </button>
                  {/each}
                </div>
              </div>
            {/if}

            <div
              class="text-muted-foreground flex items-center justify-between text-xs"
            >
              <p aria-live="polite">
                {#if !loading && !loadError}
                  {m.documents_shown({ count: items.length })}
                {/if}
              </p>
              {#if filtered}
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto p-0 text-xs"
                  onclick={reset}
                >
                  {m.documents_filter_reset()}
                </Button>
              {/if}
            </div>
          </section>
        </div>

        <div
          class={split
            ? "min-h-0 flex-1 overflow-y-auto overscroll-contain"
            : "contents"}
          bind:this={list}
        >
          {#if loadError}
            <div
              class={[
                "flex flex-col items-center gap-3 px-4 py-10 text-center",
                !split && "rounded-xl border border-dashed",
              ]}
              role="alert"
            >
              <p class="text-destructive text-sm text-pretty">{loadError}</p>
              <Button variant="outline" onclick={retry}>
                {m.common_retry()}
              </Button>
            </div>
          {:else if loading && items.length === 0}
            <ul
              class={[
                "divide-y",
                !split && "bg-card shadow-card rounded-xl border",
              ]}
              role="status"
              aria-label={m.common_loading()}
            >
              {#each [0, 1, 2] as n (n)}
                <li class="flex items-center gap-3 px-3 py-3">
                  <Skeleton class="h-12 w-9 shrink-0 rounded-md" />
                  <div class="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton class="h-4 w-2/3" />
                    <Skeleton class="h-3 w-1/3" />
                  </div>
                </li>
              {/each}
            </ul>
          {:else if items.length === 0}
            <div class={split ? "p-4" : "contents"}>
              {#if filtered}
                <EmptyState
                  icon={SearchXIcon}
                  title={m.documents_no_match_title()}
                  description={m.documents_no_match_body()}
                >
                  {#snippet actions()}
                    <Button variant="outline" onclick={reset}>
                      {m.documents_filter_reset()}
                    </Button>
                  {/snippet}
                </EmptyState>
              {:else}
                <EmptyState
                  icon={FileStackIcon}
                  title={m.documents_empty_title()}
                  description={m.documents_empty_body()}
                >
                  {#snippet actions()}
                    <Button
                      variant="outline"
                      href={resolve("settings/integrations")}
                    >
                      {m.documents_to_integrations()}
                    </Button>
                  {/snippet}
                </EmptyState>
              {/if}
            </div>
          {:else}
            <ul
              class={[
                "divide-y",
                split ? "border-b" : "bg-card shadow-card rounded-xl border",
                loading && "opacity-60",
              ]}
              aria-busy={loading}
              aria-label={m.nav_documents()}
            >
              {#each items as document (document.externalId)}
                {@const current = split && document.externalId === selectedId}
                <li
                  class={["flex items-center gap-1", !split && "ps-3 pe-1.5"]}
                >
                  <button
                    type="button"
                    class={[
                      "focus-visible:ring-ring/50 flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 text-start outline-none focus-visible:ring-[3px]",
                      split
                        ? "border-s-2 px-4 transition-colors focus-visible:ring-inset"
                        : "hover:text-foreground rounded-sm",
                      split &&
                        (current
                          ? "border-brand bg-brand/10"
                          : "hover:bg-accent/50 border-transparent"),
                    ]}
                    aria-label={split
                      ? undefined
                      : m.documents_open_aria({ title: document.title })}
                    aria-current={current ? "true" : undefined}
                    onclick={() => select(document)}
                    onkeydown={onRowKey}
                  >
                    <DocumentThumb url={document.thumbUrl} class="h-12 w-9" />
                    <span class="min-w-0 flex-1">
                      <span
                        class="line-clamp-2 block text-sm font-medium break-words"
                      >
                        {document.title}
                      </span>
                      {#if documentFacts(document)}
                        <span
                          class="text-muted-foreground mt-0.5 block text-xs break-words"
                        >
                          {documentFacts(document)}
                        </span>
                      {/if}
                      <span
                        class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                      >
                        {#if !split}
                          {#each document.tagNames.slice(0, 3) as name, index (index)}
                            <Badge variant="secondary" class="max-w-32">
                              <span class="truncate">{name}</span>
                            </Badge>
                          {/each}
                          {#if document.tagNames.length > 3}
                            <span class="text-muted-foreground">
                              +{document.tagNames.length - 3}
                            </span>
                          {/if}
                        {/if}
                        {#if warranty(document)}
                          <span class="text-muted-foreground tabular-nums">
                            {warranty(document)}
                          </span>
                        {/if}
                        {#if document.linkedTo.length > 0}
                          <span
                            class="text-muted-foreground max-w-full truncate"
                          >
                            {m.documents_used_in({
                              places: linkedPlaces(document.linkedTo),
                            })}
                          </span>
                        {:else}
                          <Badge variant="outline">
                            {m.documents_unused()}
                          </Badge>
                        {/if}
                      </span>
                    </span>
                  </button>
                  {#if !split}
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        {#snippet child({ props })}
                          <Button
                            {...props}
                            variant="ghost"
                            size="icon-sm"
                            aria-label={m.document_actions_aria({
                              title: document.title,
                            })}
                          >
                            <EllipsisVerticalIcon />
                          </Button>
                        {/snippet}
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end" class="min-w-56">
                        <DropdownMenu.Item class="min-h-10">
                          {#snippet child({ props })}
                            <a
                              {...props}
                              href={resolve(document.previewUrl)}
                              target="_blank"
                              rel="noopener"
                            >
                              <ExternalLinkIcon />{m.document_open_preview()}
                            </a>
                          {/snippet}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item class="min-h-10">
                          {#snippet child({ props })}
                            <a
                              {...props}
                              href={resolve(document.downloadUrl)}
                              download=""
                              data-sveltekit-reload
                            >
                              <DownloadIcon />{m.document_download()}
                            </a>
                          {/snippet}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  {/if}
                </li>
              {/each}
            </ul>
            {#if moreError}
              <div
                class={[
                  "flex flex-col items-center gap-3 text-center",
                  split && "p-4",
                ]}
                role="alert"
              >
                <p class="text-destructive text-sm text-pretty">{moreError}</p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={loadingMore}
                  onclick={loadMore}
                >
                  {#if loadingMore}
                    <LoaderCircleIcon class="animate-spin" />
                  {/if}
                  {m.common_retry()}
                </Button>
              </div>
            {:else if nextCursor}
              <div class={["text-center", split && "p-4"]}>
                <Button
                  type="button"
                  variant="outline"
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
      {/if}
    </div>

    {#if split}
      <div class="min-w-0 flex-1">
        {#if selected}
          <DocumentPreview
            document={selected}
            webUrl={detail.value?.webUrl ?? null}
            detailsOpen={roomy && detailsOpen}
            ondetails={toggleDetails}
          />
        {:else if detail.error}
          <div
            class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
            role="alert"
          >
            <p class="text-destructive max-w-md text-sm text-pretty">
              {detail.error}
            </p>
            <Button
              variant="outline"
              onclick={() =>
                provider && selectedId && detail.load(provider, selectedId)}
            >
              {m.common_retry()}
            </Button>
          </div>
        {:else if selectedId === undefined && !loading}
          <div class="flex h-full items-center justify-center p-6">
            <EmptyState
              icon={FileStackIcon}
              title={m.documents_preview_empty_title()}
              description={m.documents_preview_empty_body()}
            />
          </div>
        {/if}
      </div>
      {#if provider && selected && roomy && detailsOpen}
        <aside
          class="w-80 shrink-0 overflow-y-auto border-s p-4"
          aria-label={m.documents_details()}
        >
          <DocumentDetails
            {provider}
            document={selected}
            {detail}
            {canUnlink}
            {canUnlinkPages}
            onchanged={retry}
          />
        </aside>
      {/if}
    {/if}
  </div>
</div>

{#if provider}
  <DocumentDetailSheet
    bind:open={sheetOpen}
    {provider}
    document={selected}
    {detail}
    {canUnlink}
    {canUnlinkPages}
    onchanged={retry}
  />
{/if}
