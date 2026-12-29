<script lang="ts">
  import { resolve } from "$app/paths";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import ExternalLinkIcon from "@lucide/svelte/icons/external-link";
  import FileSymlinkIcon from "@lucide/svelte/icons/file-symlink";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import type { DocumentProviderKind } from "#lib/api/enums.ts";
  import type { ExternalDocument } from "#lib/api/schemas/documents.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Sheet from "#lib/components/ui/sheet/index.js";
  import type { DocumentDetail } from "#lib/documents/detail.svelte.ts";
  import { originalUrl } from "#lib/documents/preview.ts";
  import { m } from "#lib/paraglide/messages.js";
  import DocumentDetails from "./document-details.svelte";
  import DocumentThumb from "./document-thumb.svelte";

  let {
    open = $bindable(false),
    provider,
    document: shown,
    detail,
    canUnlink,
    canUnlinkPages,
    onchanged,
  }: {
    open?: boolean;
    provider: DocumentProviderKind;
    document: ExternalDocument | undefined;
    detail: DocumentDetail;
    /** The caller may remove links (the write scope). */
    canUnlink: boolean;
    /** The caller may also remove links to documentation pages (`docs:write`). */
    canUnlinkPages: boolean;
    /** After a link was removed, to refresh the list behind the sheet. */
    onchanged: () => void;
  } = $props();
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-full gap-0 p-0 sm:max-w-md">
    <Sheet.Header class="border-b p-4 pe-12">
      <Sheet.Title class="text-pretty wrap-anywhere">
        {shown?.title ?? ""}
      </Sheet.Title>
      <Sheet.Description class="text-pretty">
        {m.documents_detail_description()}
      </Sheet.Description>
    </Sheet.Header>

    {#if shown}
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
        <div class="flex items-start gap-4">
          <DocumentThumb url={shown.thumbUrl} class="h-24 w-[4.5rem]" />
          <div class="flex min-w-0 flex-1 flex-col gap-2">
            <div class="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                href={resolve(shown.previewUrl)}
                target="_blank"
                rel="noopener"
              >
                <FileTextIcon />{m.document_open_preview()}
              </Button>
              <Button
                variant="outline"
                size="sm"
                href={resolve(shown.downloadUrl)}
                download=""
                data-sveltekit-reload
              >
                <DownloadIcon />{m.document_download()}
              </Button>
              <Button
                variant="outline"
                size="sm"
                href={resolve(originalUrl(shown))}
                download=""
                data-sveltekit-reload
              >
                <FileSymlinkIcon />{m.document_download_original()}
              </Button>
              {#if detail.value?.webUrl}
                <Button
                  variant="outline"
                  size="sm"
                  href={detail.value.webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLinkIcon />{m.documents_open_in_system()}
                </Button>
              {/if}
            </div>
          </div>
        </div>

        <DocumentDetails
          {provider}
          document={shown}
          {detail}
          {canUnlink}
          {canUnlinkPages}
          {onchanged}
        />
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
