<script lang="ts">
  import { resolve } from "$app/paths";
  import UnlinkIcon from "@lucide/svelte/icons/unlink";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import type { DocumentProviderKind } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type {
    DocumentLink,
    ExternalDocument,
  } from "#lib/api/schemas/documents.ts";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Skeleton } from "#lib/components/ui/skeleton/index.js";
  import type { DocumentDetail } from "#lib/documents/detail.svelte.ts";
  import {
    documentOwnerLabels,
    documentRoleLabels,
  } from "#lib/documents/labels.ts";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    provider,
    document: shown,
    detail,
    canUnlink,
    canUnlinkPages,
    onchanged,
  }: {
    provider: DocumentProviderKind;
    /** What is known of the document: from the list, or from the document system once it answered. */
    document: ExternalDocument;
    detail: DocumentDetail;
    /** The caller may remove links (the write scope). */
    canUnlink: boolean;
    /** The caller may also remove links to documentation pages (`docs:write`). */
    canUnlinkPages: boolean;
    /** After a link was removed, to refresh the list. */
    onchanged: () => void;
  } = $props();

  let removeTarget = $state<DocumentLink | undefined>();
  let removeOpen = $state(false);

  const facts = $derived.by(() => {
    const rows: [string, string | null][] = [
      [
        m.documents_field_date(),
        shown.createdDate ? formatDay(shown.createdDate) : null,
      ],
      [m.documents_field_correspondent(), shown.correspondentName],
      [
        m.documents_field_pages(),
        shown.pageCount ? m.document_pages({ count: shown.pageCount }) : null,
      ],
      [
        m.documents_field_notes(),
        shown.noteCount > 0 ? String(shown.noteCount) : null,
      ],
      [
        m.asset_warranty_until(),
        shown.warrantyUntil ? formatDay(shown.warrantyUntil) : null,
      ],
      [
        m.asset_warranty_extended(),
        shown.warrantyExtendedUntil
          ? formatDay(shown.warrantyExtendedUntil)
          : null,
      ],
    ];
    return rows.filter((row): row is [string, string] => row[1] !== null);
  });

  const mayRemove = (link: DocumentLink) =>
    canUnlink && (link.ownerType !== "page" || canUnlinkPages);

  function askRemove(link: DocumentLink) {
    removeTarget = link;
    removeOpen = true;
  }

  async function remove() {
    if (!removeTarget) return;
    await api.call(endpoints.documentLinksDelete, {
      params: { id: removeTarget.id },
    });
    toast.success(m.document_unlinked_toast());
    onchanged();
    await detail.load(provider, shown.externalId);
  }
</script>

<div class="flex flex-col gap-5">
  {#if facts.length > 0 || shown.tagNames.length > 0}
    <dl
      class="grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm"
    >
      {#each facts as [label, value] (label)}
        <dt class="text-muted-foreground">{label}</dt>
        <dd class="font-medium wrap-anywhere">{value}</dd>
      {/each}
      {#if shown.tagNames.length > 0}
        <dt class="text-muted-foreground">
          {m.documents_field_tags()}
        </dt>
        <dd class="flex flex-wrap gap-1.5">
          {#each shown.tagNames as name, index (index)}
            <Badge variant="secondary">{name}</Badge>
          {/each}
        </dd>
      {/if}
    </dl>
  {/if}

  <section class="flex flex-col gap-2 border-t pt-4">
    <h3 class="text-sm font-semibold">{m.documents_links_title()}</h3>
    {#if detail.error}
      <div class="flex flex-col items-start gap-3" role="alert">
        <p class="text-destructive text-sm text-pretty">{detail.error}</p>
        <Button
          variant="outline"
          size="sm"
          onclick={() => detail.load(provider, shown.externalId)}
        >
          {m.common_retry()}
        </Button>
      </div>
    {:else if !detail.value}
      <div role="status" aria-label={m.common_loading()}>
        <Skeleton class="h-12 w-full rounded-md" />
      </div>
    {:else if detail.value.links.length === 0}
      <p class="text-muted-foreground text-sm text-pretty">
        {m.documents_links_none()}
      </p>
    {:else}
      <ul class="divide-y rounded-lg border">
        {#each detail.value.links as link (link.id)}
          <li class="flex items-center gap-1 ps-3 pe-1.5">
            <div
              class="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-1 py-2"
            >
              {#if link.ownerUrl}
                <a
                  href={resolve(link.ownerUrl)}
                  class="hover:text-foreground focus-visible:ring-ring/50 min-w-0 rounded-sm text-sm font-medium wrap-anywhere underline-offset-2 outline-none hover:underline focus-visible:ring-[3px]"
                >
                  {link.ownerTitle ?? documentOwnerLabels[link.ownerType]()}
                </a>
              {:else}
                <span class="text-muted-foreground text-sm">
                  {m.documents_owner_gone()}
                </span>
              {/if}
              <span
                class="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
              >
                <span>{documentOwnerLabels[link.ownerType]()}</span>
                <Badge variant="secondary">
                  {documentRoleLabels[link.role]()}
                </Badge>
                {#if link.label}
                  <span class="max-w-40 truncate">{link.label}</span>
                {/if}
              </span>
            </div>
            {#if mayRemove(link)}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={m.documents_unlink_aria({
                  owner:
                    link.ownerTitle ?? documentOwnerLabels[link.ownerType](),
                })}
                onclick={() => askRemove(link)}
              >
                <UnlinkIcon />
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>

<ConfirmDialog
  bind:open={removeOpen}
  title={m.document_unlink_title()}
  description={m.document_unlink_description({ title: shown.title })}
  confirmLabel={m.document_unlink()}
  pendingLabel={m.document_unlinking()}
  destructive
  onconfirm={remove}
/>
