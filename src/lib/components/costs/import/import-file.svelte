<script lang="ts">
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import UploadIcon from "@lucide/svelte/icons/upload";
  import { COST_IMPORT_MAX_FILE_BYTES } from "#lib/api/schemas/cost-import.ts";
  import { formatBytes } from "#lib/attachments/files.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /** Picks the spreadsheet: a button, or a file dropped on the card. The page sends it again with every change. */
  let {
    file,
    error,
    disabled = false,
    onchoose,
  }: {
    file: File | null;
    /** Why the file cannot be read (from the page or the server). */
    error?: string | undefined;
    disabled?: boolean;
    onchoose: (file: File) => void;
  } = $props();

  const ACCEPT = [
    ".xlsx",
    ".xls",
    ".csv",
    "text/csv",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ].join(",");

  let input = $state<HTMLInputElement | null>(null);
  let dragging = $state(false);
  let dragDepth = 0;

  function pick(event: Event & { currentTarget: HTMLInputElement }) {
    const chosen = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (chosen) onchoose(chosen);
  }

  const hasFiles = (event: DragEvent) =>
    event.dataTransfer?.types.includes("Files") ?? false;

  function ondragenter(event: DragEvent) {
    if (disabled || !hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    dragging = true;
  }

  function ondragleave() {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragging = false;
  }

  function ondragover(event: DragEvent) {
    if (disabled || !hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }

  function ondrop(event: DragEvent) {
    dragDepth = 0;
    dragging = false;
    if (disabled || !hasFiles(event)) return;
    event.preventDefault();
    const dropped = event.dataTransfer?.files[0];
    if (dropped) onchoose(dropped);
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.costs_import_file_title()}</Card.Title>
    <Card.Description class="text-pretty">
      {m.costs_import_intro()}
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-3">
    <div
      class={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-dashed p-4 text-center transition-colors sm:p-6",
        dragging && "border-brand bg-brand/5",
        error && "border-destructive",
      )}
      role="group"
      aria-label={m.costs_import_file_title()}
      aria-describedby={error ? "import-file-error" : "import-file-hint"}
      {ondragenter}
      {ondragleave}
      {ondragover}
      {ondrop}
    >
      {#if file}
        <div class="flex max-w-full min-w-0 items-center gap-3 text-start">
          <FileSpreadsheetIcon
            class="text-muted-foreground size-8 shrink-0"
            aria-hidden="true"
          />
          <div class="min-w-0">
            <p class="text-sm font-medium wrap-anywhere">{file.name}</p>
            <p class="text-muted-foreground text-xs tabular-nums">
              {formatBytes(file.size)}
            </p>
          </div>
        </div>
      {:else}
        <UploadIcon class="text-muted-foreground size-8" aria-hidden="true" />
        <p class="text-muted-foreground text-sm max-sm:hidden">
          {m.costs_import_drop()}
        </p>
      {/if}
      <input
        bind:this={input}
        id="import-file"
        type="file"
        accept={ACCEPT}
        class="sr-only"
        tabindex="-1"
        {disabled}
        onchange={pick}
      />
      <Button
        type="button"
        variant={file ? "outline" : "default"}
        {disabled}
        onclick={() => input?.click()}
      >
        {file ? m.costs_import_file_other() : m.costs_import_file_choose()}
      </Button>
    </div>
    <p id="import-file-hint" class="text-muted-foreground text-xs text-pretty">
      {m.costs_import_file_hint({
        max: formatBytes(COST_IMPORT_MAX_FILE_BYTES),
      })}
    </p>
    {#if error}
      <p
        id="import-file-error"
        class="text-destructive text-sm text-pretty"
        role="alert"
      >
        {error}
      </p>
    {/if}
  </Card.Content>
</Card.Root>
