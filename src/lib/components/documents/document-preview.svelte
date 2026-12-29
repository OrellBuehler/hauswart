<script lang="ts">
  import { resolve } from "$app/paths";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import ExternalLinkIcon from "@lucide/svelte/icons/external-link";
  import FileSymlinkIcon from "@lucide/svelte/icons/file-symlink";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import PanelRightIcon from "@lucide/svelte/icons/panel-right";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { ExternalDocument } from "#lib/api/schemas/documents.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { pickerErrorMessage } from "#lib/connections/errors.ts";
  import { documentFacts } from "#lib/documents/labels.ts";
  import { originalUrl, previewKind } from "#lib/documents/preview.ts";
  import type { PreviewKind } from "#lib/documents/preview.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { isAppleMobile } from "#lib/push/plan.ts";

  let {
    document,
    webUrl,
    detailsOpen,
    ondetails,
  }: {
    document: ExternalDocument;
    /** The document in the web app of the document system, once it is known. */
    webUrl: string | null;
    /** Whether the details stand next to the preview. */
    detailsOpen: boolean;
    ondetails: () => void;
  } = $props();

  /** Going through the list with the arrow keys does not ask for every document on the way. */
  const SETTLE_MS = 120;

  let answer = $state.raw<
    { src: string; kind?: PreviewKind; error?: string } | undefined
  >();
  let attempt = $state(0);
  let brokenThumb = $state<string | undefined>();

  const provider = $derived(document.provider);
  const externalId = $derived(document.externalId);
  const src = $derived(resolve(document.previewUrl));
  // An answer about the document before is none: its successor must not get a frame yet.
  const kind = $derived(answer?.src === src ? answer.kind : undefined);
  const error = $derived(answer?.src === src ? answer.error : undefined);
  const noViewer = $derived(kind === "pdf" && !navigator.pdfViewerEnabled);
  const firstPageOnly = $derived(
    kind === "pdf" &&
      !noViewer &&
      (document.pageCount ?? 0) > 1 &&
      isAppleMobile(navigator),
  );

  // The answer's headers say whether the browser can show the file, and an error arrives as one: in a
  // frame it would be a download or a line of JSON. The frame then loads the file itself.
  $effect(() => {
    const params = { provider, externalId };
    const asked = src;
    void attempt;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        const file = await api.call(endpoints.documentsPreview, {
          params,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const type = file.headers.get("content-type");
        answer = { src: asked, kind: previewKind(type) };
        controller.abort();
      } catch (err) {
        if (controller.signal.aborted) return;
        answer = {
          src: asked,
          error: pickerErrorMessage(err, params.provider),
        };
      }
    }, SETTLE_MS);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  });

  function retry() {
    answer = undefined;
    attempt += 1;
  }
</script>

<section
  class="flex h-full min-w-0 flex-col"
  aria-label={m.documents_preview()}
>
  <header class="flex min-h-16 items-center gap-2 border-b py-2 ps-4 pe-2">
    <div class="min-w-0 flex-1">
      <h2 class="line-clamp-2 text-sm font-semibold wrap-anywhere">
        {document.title}
      </h2>
      <p class="text-muted-foreground truncate text-xs">
        {documentFacts(document)}
      </p>
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon"
        href={src}
        target="_blank"
        rel="noopener"
        title={m.document_open_preview()}
        aria-label={m.document_open_preview()}
      >
        <ExternalLinkIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        href={resolve(document.downloadUrl)}
        download=""
        data-sveltekit-reload
        title={m.document_download()}
        aria-label={m.document_download()}
      >
        <DownloadIcon />
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon"
              aria-label={m.document_actions_aria({ title: document.title })}
            >
              <EllipsisVerticalIcon />
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="min-w-56">
          {#if webUrl}
            <DropdownMenu.Item class="min-h-10">
              {#snippet child({ props })}
                <!-- eslint-disable svelte/no-navigation-without-resolve -- the document system's own address -->
                <a
                  {...props}
                  href={webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLinkIcon />{m.documents_open_in_system()}
                </a>
                <!-- eslint-enable svelte/no-navigation-without-resolve -->
              {/snippet}
            </DropdownMenu.Item>
          {/if}
          <DropdownMenu.Item class="min-h-10">
            {#snippet child({ props })}
              <a
                {...props}
                href={resolve(originalUrl(document))}
                download=""
                data-sveltekit-reload
              >
                <FileSymlinkIcon />{m.document_download_original()}
              </a>
            {/snippet}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <Button
        variant={detailsOpen ? "secondary" : "ghost"}
        size="sm"
        aria-pressed={detailsOpen}
        onclick={ondetails}
      >
        <PanelRightIcon />{m.documents_details()}
      </Button>
    </div>
  </header>

  {#if firstPageOnly}
    <div
      class="bg-muted/50 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm"
    >
      <p>{m.documents_preview_first_page()}</p>
      <Button
        variant="outline"
        size="sm"
        href={src}
        target="_blank"
        rel="noopener"
      >
        {m.documents_preview_all_pages()}
      </Button>
    </div>
  {/if}

  <div class="bg-muted/40 relative min-h-0 flex-1 overflow-hidden">
    {#if error}
      <div
        class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
        role="alert"
      >
        <p class="text-destructive max-w-md text-sm text-pretty">{error}</p>
        <Button variant="outline" onclick={retry}>
          {m.common_retry()}
        </Button>
      </div>
    {:else if kind === "image"}
      <div class="flex h-full overflow-auto p-4">
        <img
          {src}
          alt={document.title}
          class="shadow-card m-auto max-w-full rounded-md"
        />
      </div>
    {:else if kind === "none" || noViewer}
      <div
        class="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
      >
        {@render page("w-48 rounded-md border")}
        <p class="text-muted-foreground max-w-sm text-sm text-pretty">
          {m.documents_preview_unsupported()}
        </p>
        <div class="flex flex-wrap justify-center gap-2">
          {#if noViewer}
            <Button href={src} target="_blank" rel="noopener">
              <FileTextIcon />{m.document_open_preview()}
            </Button>
          {/if}
          <Button
            variant="outline"
            href={resolve(document.downloadUrl)}
            download=""
            data-sveltekit-reload
          >
            <DownloadIcon />{m.document_download()}
          </Button>
        </div>
      </div>
    {:else}
      <!-- The small picture from the list stands where the first page will appear, so a click shows
           something at once; the frame covers it as soon as the viewer paints. -->
      <div
        class="flex h-full justify-center px-4 pt-16"
        role={kind ? undefined : "status"}
        aria-label={kind ? undefined : m.common_loading()}
      >
        {@render page("h-fit w-full max-w-[794px] animate-pulse opacity-60")}
      </div>
      {#if kind}
        {#key src}
          <!-- a new frame per document: another address in the same frame would be a step for Back -->
          <iframe
            src={kind === "pdf" ? `${src}#navpanes=0` : src}
            title={document.title}
            class={[
              "absolute inset-0 size-full",
              kind === "text" && "bg-white scheme-light",
            ]}
          ></iframe>
        {/key}
      {/if}
    {/if}
  </div>
</section>

{#snippet page(className: string)}
  {#if document.thumbUrl !== brokenThumb}
    {#key document.thumbUrl}
      <img
        src={resolve(document.thumbUrl)}
        alt=""
        class={className}
        onerror={() => (brokenThumb = document.thumbUrl)}
      />
    {/key}
  {/if}
{/snippet}
