<script lang="ts">
  import { goto, refreshAll } from "$app/navigation";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Attachment } from "#lib/api/schemas/attachments.ts";
  import { kindLabels } from "#lib/assets/kinds.ts";
  import ActivityLink from "#lib/components/activity/activity-link.svelte";
  import AssetNotesCard from "#lib/components/asset-notes/asset-notes-card.svelte";
  import AssetPhoto from "#lib/components/assets/asset-photo.svelte";
  import AssetContactsCard from "#lib/components/assets/asset-contacts-card.svelte";
  import AssetFactsCard from "#lib/components/assets/asset-facts-card.svelte";
  import AssetHintsCard from "#lib/components/assets/asset-hints-card.svelte";
  import AssetPartsCard from "#lib/components/assets/asset-parts-card.svelte";
  import AssetServiceLogCard from "#lib/components/assets/asset-service-log-card.svelte";
  import AssetTasksCard from "#lib/components/assets/asset-tasks-card.svelte";
  import QrCard from "#lib/components/assets/qr-card.svelte";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import Attachments from "#lib/components/attachments/attachments.svelte";
  import LinkedDocsCard from "#lib/components/docs/linked-docs-card.svelte";
  import Comments from "#lib/components/comments/comments.svelte";
  import LinkedDocuments from "#lib/components/documents/linked-documents.svelte";
  import AssetPlanLink from "#lib/components/floor-plans/asset-plan-link.svelte";
  import HintCallout from "#lib/components/hints/hint-callout.svelte";
  import AppointmentsCard from "#lib/components/appointments/appointments-card.svelte";
  import AssetInsuranceCard from "#lib/components/insurance/asset-insurance-card.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { docsFilterHref, newDocHref } from "#lib/docs/links.ts";
  import { garageHref } from "#lib/garage/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let deleteOpen = $state(false);
  let archiving = $state(false);

  const asset = $derived(data.asset);
  const canWriteDocs = $derived(data.scopes.includes("docs:write"));
  const canWrite = $derived(data.scopes.includes("write"));
  const isPlant = $derived(asset.kind === "plant");
  const pinnedHints = $derived(data.hints.filter((hint) => hint.pinned));
  const backHref = $derived(isPlant ? resolve("plants") : resolve("inventory"));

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
      await refreshAll();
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
    await goto(backHref);
  }
</script>

<svelte:head>
  <title>{asset.name} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-4 print:hidden">
    <Button
      href={backHref}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />{isPlant ? m.nav_plants() : m.nav_inventory()}
    </Button>
    <header class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <AssetPhoto
          kind={asset.kind}
          photoUrl={asset.photoUrl}
          class="size-12 rounded-xl sm:size-14"
        />
        <div class="min-w-0">
          <h1
            class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere md:text-3xl"
          >
            {asset.name}
          </h1>
          <p
            class="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 text-sm"
          >
            <span>{kindLabels[asset.kind]()}</span>
            {#if asset.roomId && asset.roomName}
              <span aria-hidden="true">·</span>
              <a
                href={resolve(`rooms/${asset.roomId}`)}
                class="hover:text-foreground min-w-0 wrap-anywhere underline-offset-4 hover:underline"
              >
                {asset.roomName}
              </a>
            {/if}
            <AssetPlanLink {...data.floorPlans} assetId={asset.id} />
            {#if asset.parentAssetId && asset.parentAssetName}
              <span aria-hidden="true">·</span>
              <a
                href={garageHref(asset.parentAssetId, "accessories")}
                class="hover:text-foreground min-w-0 wrap-anywhere underline-offset-4 hover:underline"
              >
                {m.asset_accessory_of({ name: asset.parentAssetName })}
              </a>
            {/if}
            {#if asset.archivedAt}
              <Badge variant="secondary">{m.asset_archived()}</Badge>
            {/if}
          </p>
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
              onclick={() => goto(resolve(`assets/${asset.id}/edit`))}
            >
              <PencilIcon />{m.common_edit()}
            </DropdownMenu.Item>

            <DropdownMenu.Item onclick={toggleArchive}>
              {#if asset.archivedAt}
                <ArchiveRestoreIcon />{m.asset_restore()}
              {:else}
                <ArchiveIcon />{m.asset_archive()}
              {/if}
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item
              variant="destructive"
              onclick={() => (deleteOpen = true)}
            >
              <Trash2Icon />{m.common_delete()}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    </header>
  </div>

  {#if pinnedHints.length > 0}
    <section
      class="flex flex-col gap-3 print:hidden"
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

  <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-3 print:block">
    <div class="flex min-w-0 flex-col gap-6 lg:col-span-2 print:hidden">
      <AssetFactsCard {asset} today={data.today} />

      <AssetTasksCard
        assetId={asset.id}
        tasks={data.tasks}
        timeZone={data.timeZone}
        today={data.today}
      />

      <AppointmentsCard
        appointments={data.appointments}
        timeZone={data.timeZone}
        today={data.today}
        {canWrite}
        defaults={{ assetId: asset.id, assetName: asset.name }}
      />

      <AssetNotesCard
        assetId={asset.id}
        assetName={asset.name}
        notes={data.notes}
        {canWrite}
      />

      {#if data.insurance.length > 0}
        <AssetInsuranceCard
          assetId={asset.id}
          policies={data.insurance}
          today={data.today}
        />
      {/if}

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
      <AssetServiceLogCard
        assetId={asset.id}
        entries={data.serviceLog.items}
        nextCursor={data.serviceLog.nextCursor}
        today={data.today}
        currency={data.currency}
        odometerUnit={null}
      />

      <Comments entityType="asset" entityId={asset.id} />
    </div>

    <div class="min-w-0 lg:sticky lg:top-16">
      <QrCard {asset} origin={page.url.origin} />
    </div>
  </div>

  <ActivityLink entityType="asset" entityId={asset.id} />
</div>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.asset_delete_title()}
  description={m.asset_delete_description({ name: asset.name })}
  confirmLabel={m.common_delete()}
  pendingLabel={m.common_deleting()}
  destructive
  onconfirm={remove}
/>
