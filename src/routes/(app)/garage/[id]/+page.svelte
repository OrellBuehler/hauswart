<script lang="ts">
  import { afterNavigate, goto, refreshAll } from "$app/navigation";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import BoxIcon from "@lucide/svelte/icons/box";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Attachment } from "#lib/api/schemas/attachments.ts";
  import ActivityLink from "#lib/components/activity/activity-link.svelte";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import AppointmentsCard from "#lib/components/appointments/appointments-card.svelte";
  import AssetNotesCard from "#lib/components/asset-notes/asset-notes-card.svelte";
  import AssetContactsCard from "#lib/components/assets/asset-contacts-card.svelte";
  import AssetFactsCard from "#lib/components/assets/asset-facts-card.svelte";
  import AssetHintsCard from "#lib/components/assets/asset-hints-card.svelte";
  import AssetPartsCard from "#lib/components/assets/asset-parts-card.svelte";
  import AssetPhoto from "#lib/components/assets/asset-photo.svelte";
  import AssetServiceLogCard from "#lib/components/assets/asset-service-log-card.svelte";
  import AssetTasksCard from "#lib/components/assets/asset-tasks-card.svelte";
  import QrCard from "#lib/components/assets/qr-card.svelte";
  import Attachments from "#lib/components/attachments/attachments.svelte";
  import Comments from "#lib/components/comments/comments.svelte";
  import LinkedDocsCard from "#lib/components/docs/linked-docs-card.svelte";
  import LinkedDocuments from "#lib/components/documents/linked-documents.svelte";
  import AccessoriesPanel from "#lib/components/garage/accessories-panel.svelte";
  import CarStage from "#lib/components/garage/car-stage.svelte";
  import LatestBillsCard from "#lib/components/garage/latest-bills-card.svelte";
  import ModelDialog from "#lib/components/garage/model-dialog.svelte";
  import PartMenu from "#lib/components/garage/part-menu.svelte";
  import HintCallout from "#lib/components/hints/hint-callout.svelte";
  import AssetInsuranceCard from "#lib/components/insurance/asset-insurance-card.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import FuelLogCard from "#lib/components/vehicles/fuel-log-card.svelte";
  import OdometerDialog from "#lib/components/vehicles/odometer-dialog.svelte";
  import OdometerHistoryCard from "#lib/components/vehicles/odometer-history-card.svelte";
  import PlateBadge from "#lib/components/vehicles/plate-badge.svelte";
  import TireSetsCard from "#lib/components/vehicles/tire-sets-card.svelte";
  import VehicleCard from "#lib/components/vehicles/vehicle-card.svelte";
  import VehicleCostsCard from "#lib/components/vehicles/vehicle-costs-card.svelte";
  import VehicleSetupDialog from "#lib/components/vehicles/vehicle-setup-dialog.svelte";
  import { docsFilterHref, newDocHref } from "#lib/docs/links.ts";
  import { roomHref } from "#lib/links.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDay } from "#lib/format.ts";
  import {
    garageHref,
    garageListHref,
    NOTES_ANCHOR,
  } from "#lib/garage/links.ts";
  import {
    menuPartHasNodes,
    menuPartOf,
    modelPartFor,
    partOfNode,
  } from "#lib/garage/model-parts.ts";
  import { parsePart, partLabel, type GaragePart } from "#lib/garage/parts.ts";
  import {
    accessoriesStatus,
    energyStatus,
    overviewStatus,
    papersStatus,
    serviceStatus,
    tiresStatus,
    type PartStatus,
  } from "#lib/garage/status.ts";
  import {
    gotoFromOverlay,
    invalidateAfterOverlay,
  } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { statsYears } from "#lib/vehicles/cost-card.ts";
  import { formatOdometer } from "#lib/vehicles/format.ts";
  import { findExistingTask } from "#lib/vehicles/setup.ts";
  import { mountedSet } from "#lib/vehicles/tire-view.ts";
  import { cn } from "#lib/utils.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let hovered = $state<GaragePart | null>(null);
  let panel = $state<HTMLElement>();
  let recordOpen = $state(false);
  let setupOpen = $state(false);
  let deleteOpen = $state(false);
  let archiving = $state(false);
  let modelOpen = $state(false);
  let modelViewing = $state(false);

  const asset = $derived(data.asset);
  const vehicle = $derived(data.vehicle);
  const details = $derived(vehicle.details);
  const odometer = $derived(details.odometer);
  const canWriteDocs = $derived(data.scopes.includes("docs:write"));
  const canWrite = $derived(data.scopes.includes("write"));
  const canWriteCosts = $derived(data.scopes.includes("costs:write"));
  const pinnedHints = $derived(data.hints.filter((hint) => hint.pinned));

  /** The part in the address; the page below the hero shows its panel. */
  const part = $derived(parsePart(page.url.searchParams.get("part")));

  /** A phone shows a chosen part as a page of its own: only its name and its panel, the arrow in the header leads back to the car. */
  const partPage = $derived(part !== "overview");

  /**
   * The part of the 3D model that moves out of the car: the row under the pointer or with focus, else the part in
   * the address. A row whose part has no nodes in the model changes nothing, so the car stays as the address has it.
   */
  const model = $derived(data.vehicle.model);
  const modelPart = $derived.by(() => {
    if (!model) return null;
    const menu =
      hovered && menuPartHasNodes(model.parts, hovered) ? hovered : part;
    return menuPartHasNodes(model.parts, menu) ? modelPartFor(menu) : null;
  });

  /** A click on the model chooses the part its node belongs to, as the menu does. */
  function pickPart(node: string | null) {
    if (!model || node === null) return;
    const picked = partOfNode(model.parts, node);
    if (!picked) return;
    const target = menuPartOf(picked);
    if (target === part) return;
    void goto(garageHref(asset.id, target), { reset: false });
  }

  const statuses = $derived.by((): Record<GaragePart, PartStatus> => {
    const sets = vehicle.tireSets.filter((set) => set.retiredAt === null);
    return {
      overview: overviewStatus({
        tasks: data.tasks,
        appointments: data.appointments,
        today: data.today,
        timeZone: data.timeZone,
      }),
      tires: tiresStatus(mountedSet(sets) ?? null, sets.length),
      service: serviceStatus({
        task: findExistingTask("service", data.tasks, asset.id) ?? null,
        openNotes: data.notes.length,
        unit: details.odometerUnit,
        today: data.today,
      }),
      energy: energyStatus({
        fuelType: details.fuelType,
        logs: vehicle.fuelLogs.items,
        consumption: vehicle.stats.consumption,
        odometerUnit: details.odometerUnit,
        today: data.today,
      }),
      papers: papersStatus({ policies: data.insurance, today: data.today }),
      accessories: accessoriesStatus({
        accessories: data.accessories,
        today: data.today,
      }),
    };
  });

  /**
   * A new vehicle comes here with `?termine=1`: the dialog for its recurring tasks opens once, the address is
   * cleaned first. A part chosen from the menu leaves the panel in view: on a phone it starts below the fold.
   */
  afterNavigate(({ from, to, shallow, type }) => {
    if (shallow && type === "goto") return;
    if (
      type === "link" &&
      from?.url.pathname === to?.url.pathname &&
      from?.url.searchParams.get("part") !== to?.url.searchParams.get("part")
    ) {
      showPart(to?.url.hash ?? "");
    }
    // The forward from `/assets/<id>` loses `#notes`; `at=notes` carries it.
    if (
      type !== "popstate" &&
      !to?.url.hash &&
      to?.url.searchParams.get("at") === NOTES_ANCHOR
    ) {
      document.getElementById(NOTES_ANCHOR)?.scrollIntoView({ block: "start" });
    }
    if (!canWrite) return;
    if (page.url.searchParams.get("termine") !== "1") return;
    goto(garageHref(asset.id, part), {
      shallow: true,
      replace: true,
      state: page.state,
    });
    setupOpen = true;
  });

  /**
   * A phone starts a chosen part at the top, like any other page. Up to `lg` the menu is a list above the panel, so the
   * panel comes up when it starts in the lower part of the screen; from `lg` the menu sits beside the car and
   * scrolling would take it out of view.
   */
  function showPart(hash: string) {
    if (!matchMedia("(min-width: 768px)").matches) {
      if (!hash) window.scrollTo(0, 0);
      return;
    }
    if (!panel || matchMedia("(min-width: 1024px)").matches) return;
    if (panel.getBoundingClientRect().top < window.innerHeight * 0.6) return;
    panel.scrollIntoView({
      block: "start",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }

  async function toggleArchive() {
    if (archiving) return;
    archiving = true;
    try {
      const archived = !asset.archivedAt;
      await api.call(endpoints.assetsUpdate, {
        params: { id: asset.id },
        body: { archived },
      });
      toast.success(
        archived
          ? m.asset_archived_toast({ name: asset.name })
          : m.asset_restored_toast({ name: asset.name }),
      );
      if (archived) await goto(garageListHref());
      else await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      archiving = false;
    }
  }

  async function setPhoto(attachment: Attachment | null) {
    await api.call(endpoints.assetsUpdate, {
      params: { id: asset.id },
      body: { photoAttachmentId: attachment?.id ?? null },
    });
    await refreshAll();
  }

  async function remove() {
    const { id, name } = asset;
    await api.call(endpoints.assetsDelete, { params: { id } });
    toast.success(m.asset_deleted_toast({ name }));
    await gotoFromOverlay(garageListHref(), { refreshAll: true });
  }
</script>

<svelte:head>
  <title>{asset.name} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-4 print:hidden">
    <Button
      href={garageListHref()}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />{m.nav_garage()}
    </Button>
    <header class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <AssetPhoto
          kind={asset.kind}
          photoUrl={asset.photoUrl}
          class={cn(
            "size-12 rounded-xl sm:size-14",
            partPage && "max-md:hidden",
          )}
        />
        <div class="min-w-0">
          <h1
            class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere md:text-3xl"
          >
            {#if partPage}
              <span class="md:hidden">{partLabel(part, details.fuelType)}</span>
              <span class="max-md:hidden">{asset.name}</span>
            {:else}
              {asset.name}
            {/if}
          </h1>
          {#if partPage}
            <p
              class="text-muted-foreground mt-0.5 text-sm wrap-anywhere md:hidden"
            >
              {asset.name}
            </p>
          {/if}
          {#if details.plate || asset.archivedAt || asset.roomId}
            <p
              class={cn(
                "mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm",
                partPage && "max-md:hidden",
              )}
            >
              {#if details.plate}
                <PlateBadge plate={details.plate} />
              {/if}
              {#if asset.roomId && asset.roomName}
                <a
                  href={roomHref(asset.roomId)}
                  class="text-muted-foreground hover:underline"
                >
                  {asset.roomName}
                </a>
              {/if}
              {#if asset.archivedAt}
                <Badge variant="secondary">{m.asset_archived()}</Badge>
              {/if}
            </p>
          {/if}
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <Button
          href={resolve(`assets/${asset.id}/edit`)}
          variant="outline"
          class="max-sm:hidden"
        >
          <PencilIcon />{m.common_edit()}
        </Button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant="outline"
                size="icon"
                aria-label={m.asset_actions()}
              >
                <EllipsisVerticalIcon />
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item
              class="sm:hidden"
              onSelect={() => goto(resolve(`assets/${asset.id}/edit`))}
            >
              <PencilIcon />{m.common_edit()}
            </DropdownMenu.Item>
            {#if canWrite && !model && !vehicle.modelFailed}
              <DropdownMenu.Item
                class="md:hidden"
                onSelect={() => (modelOpen = true)}
              >
                <BoxIcon />{m.garage_model_upload()}
              </DropdownMenu.Item>
            {/if}
            <DropdownMenu.Item onSelect={toggleArchive}>
              {#if asset.archivedAt}
                <ArchiveRestoreIcon />{m.asset_restore()}
              {:else}
                <ArchiveIcon />{m.asset_archive()}
              {/if}
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item
              variant="destructive"
              onSelect={() => (deleteOpen = true)}
            >
              <Trash2Icon />{m.common_delete()}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    </header>
    <div
      class={cn(
        "bg-muted/40 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 rounded-xl border p-4",
        partPage && "max-md:hidden",
      )}
    >
      <div class="min-w-0">
        <p class="text-muted-foreground text-xs">
          {m.vehicle_odometer_title()}
        </p>
        {#if odometer}
          <p
            class="mt-0.5 text-2xl font-semibold tracking-tight wrap-anywhere tabular-nums"
          >
            {formatOdometer(odometer.value, odometer.unit)}
          </p>
          <p class="text-muted-foreground mt-0.5 text-xs tabular-nums">
            {m.vehicle_odometer_as_of({ date: formatDay(odometer.date) })}
          </p>
        {:else}
          <p class="mt-1 text-sm font-medium">{m.vehicle_odometer_none()}</p>
        {/if}
      </div>
      {#if canWrite}
        <Button size="lg" onclick={() => (recordOpen = true)}>
          <GaugeIcon />{m.vehicle_record_odometer()}
        </Button>
      {/if}
    </div>
  </div>

  {#if pinnedHints.length > 0}
    <section
      class={cn(
        "flex flex-col gap-3 print:hidden",
        partPage && "max-md:hidden",
      )}
      aria-labelledby="asset-pinned-hints"
    >
      <h2 id="asset-pinned-hints" class="text-sm font-semibold">
        {m.qr_hints_title()}
      </h2>
      <ul class="flex flex-col gap-3">
        {#each pinnedHints as hint (hint.id)}
          <HintCallout {hint} prominent />
        {/each}
      </ul>
    </section>
  {/if}

  <div
    class={cn(
      "grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] lg:gap-6 print:hidden",
      partPage && !model && "max-md:hidden",
    )}
  >
    <CarStage
      class={cn(
        !model && !vehicle.modelFailed && !asset.photoUrl && "max-md:hidden",
      )}
      {asset}
      active={part}
      {hovered}
      {model}
      {modelPart}
      modelUnavailable={vehicle.modelFailed}
      suspended={modelViewing}
      {canWrite}
      onpick={pickPart}
      onmanage={() => (modelOpen = true)}
      onretry={() => void refreshAll()}
    />
    <PartMenu
      assetId={asset.id}
      active={part}
      fuelType={details.fuelType}
      {statuses}
      bind:hovered
      class={cn(partPage && "max-md:hidden")}
    />
  </div>

  <section
    bind:this={panel}
    aria-label={partLabel(part, details.fuelType)}
    class={cn(
      "flex min-w-0 scroll-mt-16 flex-col gap-6",
      part !== "papers" && "print:hidden",
    )}
  >
    {#if part === "overview"}
      <AppointmentsCard
        appointments={data.appointments}
        timeZone={data.timeZone}
        today={data.today}
        {canWrite}
        defaults={{ assetId: asset.id, assetName: asset.name }}
      />

      <AssetTasksCard
        assetId={asset.id}
        tasks={data.tasks}
        timeZone={data.timeZone}
        today={data.today}
        onsetup={canWrite ? () => (setupOpen = true) : undefined}
      />

      <AssetNotesCard
        assetId={asset.id}
        assetName={asset.name}
        notes={data.notes}
        {canWrite}
      />

      <LatestBillsCard
        assetId={asset.id}
        entries={data.bills}
        canAddCost={canWriteCosts}
      />

      <VehicleCostsCard
        assetId={asset.id}
        year={vehicle.year}
        stats={vehicle.yearStats}
        years={statsYears(data.today, [
          vehicle.stats.from,
          details.firstRegistration,
          asset.purchaseDate,
        ])}
        canAddCost={canWriteCosts}
      />
    {:else if part === "tires"}
      <TireSetsCard
        assetId={asset.id}
        sets={vehicle.tireSets}
        vehicle={details}
        today={data.today}
        {canWrite}
      />
    {:else if part === "service"}
      <OdometerHistoryCard
        assetId={asset.id}
        unit={details.odometerUnit}
        readings={vehicle.readings.items}
        nextCursor={vehicle.readings.nextCursor}
        {canWrite}
      />

      <AssetServiceLogCard
        assetId={asset.id}
        entries={data.serviceLog.items}
        nextCursor={data.serviceLog.nextCursor}
        today={data.today}
        currency={data.currency}
        odometerUnit={details.odometerUnit}
      />

      <AssetNotesCard
        assetId={asset.id}
        assetName={asset.name}
        notes={data.notes}
        {canWrite}
      />
    {:else if part === "energy"}
      <FuelLogCard
        assetId={asset.id}
        logs={vehicle.fuelLogs.items}
        nextCursor={vehicle.fuelLogs.nextCursor}
        stats={vehicle.stats}
        vehicle={details}
        books={vehicle.books}
        currency={data.currency}
        today={data.today}
        people={vehicle.people}
        currentUserId={data.user.id}
        canWrite={canWriteCosts}
        offerReceipt={!asset.archivedAt}
      />
    {:else if part === "papers"}
      <div
        class="grid grid-cols-1 items-start gap-6 lg:grid-cols-3 print:block"
      >
        <div class="flex min-w-0 flex-col gap-6 lg:col-span-2 print:hidden">
          <VehicleCard
            assetId={asset.id}
            vehicle={details}
            books={vehicle.books}
            {canWrite}
          />

          <AssetFactsCard {asset} today={data.today} />

          <AssetInsuranceCard
            assetId={asset.id}
            policies={data.insurance}
            today={data.today}
          />

          <LinkedDocsCard
            title={m.asset_docs_title()}
            pages={data.pages}
            createHref={newDocHref({ assetId: asset.id, section: "device" })}
            moreHref={docsFilterHref({ assetId: asset.id })}
            emptyTitle={m.asset_docs_empty_title()}
            createLabel={m.docs_create_page()}
            moreLabel={m.docs_show_all({ count: data.pages.length })}
            canWrite={canWriteDocs}
          />

          <Attachments
            ownerType="asset"
            ownerId={asset.id}
            title={m.asset_files_title()}
            primaryId={asset.photoAttachmentId}
            onprimary={setPhoto}
            onchange={() => refreshAll()}
          />

          <LinkedDocuments ownerType="asset" ownerId={asset.id} />

          <AssetHintsCard assetId={asset.id} hints={data.hints} />
          <AssetContactsCard assetId={asset.id} links={data.contacts} />
          <AssetPartsCard
            assetId={asset.id}
            parts={data.parts}
            currency={data.currency}
          />

          <Comments entityType="asset" entityId={asset.id} />
        </div>

        <div class="min-w-0 lg:sticky lg:top-16">
          <QrCard {asset} origin={page.url.origin} />
        </div>
      </div>
    {:else}
      <AccessoriesPanel
        vehicle={asset}
        accessories={data.accessories}
        today={data.today}
        {canWrite}
      />
    {/if}
  </section>

  <ActivityLink entityType="asset" entityId={asset.id} />
</div>

<OdometerDialog
  bind:open={recordOpen}
  assetId={asset.id}
  unit={details.odometerUnit}
  today={data.today}
  latest={odometer}
  onsaved={invalidateAfterOverlay}
/>

<ModelDialog
  bind:open={modelOpen}
  assetId={asset.id}
  name={asset.name}
  {model}
  summary={details.model ?? null}
  bind:viewing={modelViewing}
  onchanged={invalidateAfterOverlay}
/>

<VehicleSetupDialog
  bind:open={setupOpen}
  assetId={asset.id}
  assetName={asset.name}
  firstRegistration={details.firstRegistration}
  unit={details.odometerUnit}
  today={data.today}
  tasks={data.tasks}
  onfinished={() => refreshAll()}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.asset_delete_title()}
  description={m.asset_delete_description({ name: asset.name })}
  confirmLabel={m.common_delete()}
  pendingLabel={m.common_deleting()}
  destructive
  onconfirm={remove}
/>
