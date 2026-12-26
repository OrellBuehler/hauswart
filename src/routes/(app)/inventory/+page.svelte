<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import BoxesIcon from "@lucide/svelte/icons/boxes";
  import FileSearchIcon from "@lucide/svelte/icons/file-search";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import QrCodeIcon from "@lucide/svelte/icons/qr-code";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SearchXIcon from "@lucide/svelte/icons/search-x";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import { INVENTORY_KINDS, kindLabels } from "#lib/assets/kinds.ts";
  import {
    emptyFilter,
    filterAssets,
    activeFilterCount,
    isFiltered,
    type AssetFilter,
  } from "#lib/assets/filter.ts";
  import { newAssetHref } from "#lib/assets/links.ts";
  import { WARRANTY_STATUSES, warrantyStatus } from "#lib/assets/warranty.ts";
  import AssetKindIcon from "#lib/components/assets/asset-kind-icon.svelte";
  import AssetPhoto from "#lib/components/assets/asset-photo.svelte";
  import AssetRow from "#lib/components/assets/asset-row.svelte";
  import OptionSelect from "#lib/components/assets/option-select.svelte";
  import RoomPicker from "#lib/components/assets/room-picker.svelte";
  import WarrantyBadge from "#lib/components/assets/warranty-badge.svelte";
  import DeviceSuggestionsSheet from "#lib/components/connections/device-suggestions-sheet.svelte";
  import CommentCount from "#lib/components/comments/comment-count.svelte";
  import DocumentSuggestionsSheet from "#lib/components/documents/document-suggestions-sheet.svelte";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import Fab from "#lib/components/app/fab.svelte";
  import FilterButton from "#lib/components/app/filter-button.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import * as Table from "#lib/components/ui/table/index.js";
  import { DocumentSystem } from "#lib/documents/system.svelte.ts";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps, Snapshot } from "./$types";

  let { data }: PageProps = $props();

  let filter = $state<AssetFilter>({ ...emptyFilter });

  /** Coming back from a device keeps the search and filters. */
  export const snapshot: Snapshot<AssetFilter> = {
    capture: () => $state.snapshot(filter),
    restore: (value) => (filter = { ...emptyFilter, ...value }),
  };
  let filtersOpen = $state(false);
  const activeCount = $derived(activeFilterCount(filter));
  let suggestionsOpen = $state(false);
  let receiptsOpen = $state(false);

  const documents = new DocumentSystem();
  $effect(() => documents.start());

  const warrantyLabels = {
    valid: () => m.warranty_filter_valid(),
    expiring: () => m.warranty_filter_expiring(),
    expired: () => m.warranty_filter_expired(),
    unknown: () => m.warranty_filter_unknown(),
  };

  const kindOptions = INVENTORY_KINDS.map((kind) => ({
    value: kind,
    label: kindLabels[kind](),
  }));
  const warrantyOptions = WARRANTY_STATUSES.map((status) => ({
    value: status,
    label: warrantyLabels[status](),
  }));
  const visible = $derived(
    filterAssets(data.assets, filter, data.today).sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  );
  const filtered = $derived(isFiltered(filter));
  const hasArchived = $derived(data.assets.some((a) => a.archivedAt));
  const total = $derived(data.assets.filter((a) => !a.archivedAt).length);

  function reset() {
    filter = { ...emptyFilter };
  }

  function details(asset: (typeof data.assets)[number]): string {
    return [asset.manufacturer, asset.model].filter(Boolean).join(" ");
  }
</script>

<svelte:head>
  <title>{m.nav_inventory()} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader title={m.nav_inventory()} description={m.inventory_description()}>
    {#snippet actions()}
      {#if data.suggestionsAvailable}
        <Button variant="outline" onclick={() => (suggestionsOpen = true)}>
          <SparklesIcon />{m.inventory_suggestions()}
        </Button>
      {/if}
      {#if documents.provider}
        <Button variant="outline" onclick={() => (receiptsOpen = true)}>
          <FileSearchIcon />{m.inventory_receipts()}
        </Button>
      {/if}
      <Button
        href={resolve("inventory/qr")}
        variant="outline"
        class="max-sm:hidden"
      >
        <QrCodeIcon />{m.inventory_qr_sheet()}
      </Button>
      <Button href={newAssetHref("device")} class="max-md:hidden">
        <PlusIcon />{m.inventory_create()}
      </Button>
    {/snippet}
  </PageHeader>

  {#if data.assets.length === 0}
    <EmptyState
      icon={BoxesIcon}
      title={m.inventory_empty_title()}
      description={m.inventory_empty_body()}
    >
      {#snippet actions()}
        <Button href={newAssetHref("device")}>
          <PlusIcon />{m.inventory_create()}
        </Button>
        {#if data.suggestionsAvailable}
          <Button variant="outline" onclick={() => (suggestionsOpen = true)}>
            <SparklesIcon />{m.inventory_suggestions()}
          </Button>
        {/if}
        {#if documents.provider}
          <Button variant="outline" onclick={() => (receiptsOpen = true)}>
            <FileSearchIcon />{m.inventory_receipts()}
          </Button>
        {/if}
      {/snippet}
    </EmptyState>
  {:else}
    <section class="flex flex-col gap-3" aria-label={m.inventory_filters()}>
      <div class="flex items-center gap-2">
        <div class="relative min-w-0 flex-1">
          <SearchIcon
            class="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            type="search"
            class="h-10 ps-9"
            placeholder={m.inventory_search_placeholder()}
            aria-label={m.inventory_search()}
            autocomplete="off"
            bind:value={filter.q}
          />
        </div>
        <FilterButton
          bind:open={filtersOpen}
          count={activeCount}
          controls="inventory-filters"
        />
      </div>
      {#if filtersOpen}
        <div
          id="inventory-filters"
          class="bg-card shadow-card grid grid-cols-2 gap-4 rounded-xl border p-4 lg:grid-cols-3"
        >
          <div class="flex flex-col gap-2 max-lg:col-span-2">
            <Label for="inventory-room">{m.asset_room()}</Label>
            <RoomPicker
              id="inventory-room"
              rooms={data.rooms}
              bind:value={filter.roomId}
              noneLabel={m.inventory_filter_all_rooms()}
            />
          </div>
          <div class="flex min-w-0 flex-col gap-2">
            <Label for="inventory-kind">{m.asset_kind()}</Label>
            <OptionSelect
              id="inventory-kind"
              options={kindOptions}
              bind:value={filter.kind}
              noneLabel={m.inventory_filter_all_kinds()}
            />
          </div>
          <div class="flex min-w-0 flex-col gap-2">
            <Label for="inventory-warranty">{m.asset_warranty()}</Label>
            <OptionSelect
              id="inventory-warranty"
              options={warrantyOptions}
              bind:value={filter.warranty}
              noneLabel={m.inventory_filter_all_warranties()}
            />
          </div>
          {#if hasArchived}
            <div
              class="col-span-2 flex items-center justify-between gap-3 lg:col-span-1"
            >
              <Label for="inventory-archived">
                {m.inventory_show_archived()}
              </Label>
              <Switch id="inventory-archived" bind:checked={filter.archived} />
            </div>
          {/if}
        </div>
      {/if}
      <div
        class="text-muted-foreground flex items-center justify-between text-xs"
      >
        <p aria-live="polite">
          {filtered
            ? m.inventory_result_count({ shown: visible.length, total })
            : m.inventory_count({ count: total })}
        </p>
        {#if filtered}
          <Button
            variant="link"
            size="sm"
            class="h-auto p-0 text-xs"
            onclick={reset}
          >
            {m.inventory_filter_reset()}
          </Button>
        {/if}
      </div>
    </section>

    {#if visible.length === 0}
      <EmptyState
        icon={SearchXIcon}
        title={m.inventory_no_results_title()}
        description={m.inventory_no_results_body()}
      >
        {#snippet actions()}
          <Button variant="outline" onclick={reset}>
            {m.inventory_filter_reset()}
          </Button>
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="divide-y rounded-lg border md:hidden">
        {#each visible as asset (asset.id)}
          <AssetRow {asset} today={data.today} showRoom />
        {/each}
      </ul>

      <div class="rounded-lg border max-md:hidden">
        <Table.Root>
          <Table.Header>
            <Table.Row>
              <Table.Head>{m.asset_name()}</Table.Head>
              <Table.Head>{m.asset_room()}</Table.Head>
              <Table.Head>{m.inventory_col_model()}</Table.Head>
              <Table.Head>{m.asset_purchase_date()}</Table.Head>
              <Table.Head>{m.asset_warranty()}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each visible as asset (asset.id)}
              {@const warranty = warrantyStatus(asset, data.today)}
              <Table.Row class="relative">
                <Table.Cell class="font-medium">
                  <a
                    href={resolve(`assets/${asset.id}`)}
                    class="focus-visible:ring-ring/50 focus-visible:after:ring-ring/50 flex items-center gap-2.5 rounded-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px]"
                  >
                    {#if asset.photoUrl}
                      <AssetPhoto
                        kind={asset.kind}
                        photoUrl={asset.photoUrl}
                        class="size-8 rounded-md"
                      />
                    {:else}
                      <AssetKindIcon
                        kind={asset.kind}
                        class="text-muted-foreground"
                      />
                    {/if}
                    <span class="truncate">{asset.name}</span>
                    <CommentCount count={asset.commentCount} class="shrink-0" />
                    {#if asset.archivedAt}
                      <Badge variant="secondary">{m.asset_archived()}</Badge>
                    {/if}
                  </a>
                </Table.Cell>
                <Table.Cell class="text-muted-foreground">
                  {asset.roomName ?? "–"}
                </Table.Cell>
                <Table.Cell class="text-muted-foreground">
                  {details(asset) || "–"}
                </Table.Cell>
                <Table.Cell class="text-muted-foreground tabular-nums">
                  {asset.purchaseDate ? formatDay(asset.purchaseDate) : "–"}
                </Table.Cell>
                <Table.Cell>
                  {#if warranty.status === "unknown"}
                    <span class="text-muted-foreground">–</span>
                  {:else}
                    <WarrantyBadge info={warranty} />
                  {/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
    {/if}
  {/if}
</div>

<Fab href={newAssetHref("device")} label={m.inventory_create()} />

{#if data.suggestionsAvailable}
  <DeviceSuggestionsSheet
    bind:open={suggestionsOpen}
    rooms={data.rooms}
    onadded={refreshAll}
  />
{/if}

{#if documents.provider}
  <DocumentSuggestionsSheet
    bind:open={receiptsOpen}
    kind="asset"
    provider={documents.provider}
    onadded={refreshAll}
  />
{/if}
