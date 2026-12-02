<script lang="ts">
  import BoxIcon from "@lucide/svelte/icons/box";
  import InfoIcon from "@lucide/svelte/icons/info";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import UploadIcon from "@lucide/svelte/icons/upload";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import {
    emptyVehicleModelParts,
    type VehicleModel,
    type VehicleModelParts,
  } from "#lib/api/schemas/vehicle-models.ts";
  import { formatBytes } from "#lib/attachments/files.ts";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import ModelPartsEditor from "#lib/components/garage/model-parts-editor.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Tabs from "#lib/components/ui/tabs/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDateTime } from "#lib/format.ts";
  import {
    modelUploadError,
    partsSaveError,
    precheckModel,
    refusalMessage,
  } from "#lib/garage/model-errors.ts";
  import {
    assignedCount,
    guessParts,
    samePartMap,
    sanitizeParts,
  } from "#lib/garage/model-parts.ts";
  import { m } from "#lib/paraglide/messages.js";

  /**
   * Everything about a car's 3D model in one dialog: upload or replace the file, assign its nodes to the parts of the
   * car, delete it. It works on its own copy of the model, so what an upload answers is there at once; the page
   * is refreshed when the dialog closes after a change (`onchanged`).
   */
  let {
    open = $bindable(false),
    assetId,
    name,
    model,
    onchanged,
  }: {
    open?: boolean;
    assetId: string;
    /** The car's name. */
    name: string;
    /** The model the page has, null for none. */
    model: VehicleModel | null;
    /** Something changed on the server: the page reloads what it shows. */
    onchanged: () => void | Promise<void>;
  } = $props();

  type Step = "file" | "parts";

  let step = $state<Step>("file");
  let current = $state.raw<VehicleModel | null>(null);
  let draft = $state<VehicleModelParts>(emptyVehicleModelParts());
  let pending = $state<"upload" | "save" | "delete" | null>(null);
  let error = $state<string | undefined>();
  let notice = $state<string | undefined>();
  let changed = $state(false);
  let deleteOpen = $state(false);
  let input = $state<HTMLInputElement>();
  let wasOpen = false;

  const dirty = $derived(
    current !== null && !samePartMap(draft, current.parts),
  );

  // Every time it opens it starts from what the page has.
  $effect(() => {
    if (open) {
      if (wasOpen) return;
      wasOpen = true;
      current = model;
      draft = sanitizeParts(model?.parts, model?.nodes ?? []);
      step = "file";
      error = undefined;
      notice = undefined;
      changed = false;
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    if (changed) {
      changed = false;
      Promise.resolve(onchanged()).catch((err: unknown) =>
        toast.error(apiErrorMessage(err)),
      );
    }
  });

  function chosen(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    // the same file can be chosen again
    event.currentTarget.value = "";
    if (file) void upload(file);
  }

  async function upload(file: File) {
    error = undefined;
    notice = undefined;
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const refused = precheckModel(file.size, head);
    if (refused) {
      error = refusalMessage(refused);
      return;
    }
    const hadAssignments = current !== null && assignedCount(current.parts) > 0;
    pending = "upload";
    try {
      const result = await api.call(endpoints.vehicleModelPut, {
        params: { id: assetId },
        body: { file },
      });
      current = result;
      changed = true;
      if (assignedCount(result.parts) > 0) {
        draft = sanitizeParts(result.parts, result.nodes);
        notice = m.garage_model_notice_kept();
        return;
      }
      const guess = guessParts(result.nodes);
      draft = guess;
      const found = assignedCount(guess);
      if (found > 0) {
        notice = hadAssignments
          ? m.garage_model_notice_reset_guess({ count: found })
          : m.garage_model_notice_guess({ count: found });
        step = "parts";
      } else {
        notice = hadAssignments
          ? m.garage_model_notice_reset()
          : m.garage_model_notice_no_guess();
      }
    } catch (err) {
      error = modelUploadError(err);
    } finally {
      pending = null;
    }
  }

  async function save() {
    if (pending || !current) return;
    error = undefined;
    pending = "save";
    try {
      const result = await api.call(endpoints.vehicleModelPatch, {
        params: { id: assetId },
        body: { parts: draft },
      });
      current = result;
      draft = result.parts;
      changed = true;
      toast.success(m.garage_model_parts_saved_toast());
      open = false;
    } catch (err) {
      error = partsSaveError(err);
    } finally {
      pending = null;
    }
  }

  async function remove() {
    if (!current) return;
    const { filename } = current;
    await api.call(endpoints.vehicleModelDelete, { params: { id: assetId } });
    toast.success(m.garage_model_deleted_toast({ filename }));
    current = null;
    changed = true;
    open = false;
  }
</script>

<Dialog.Root
  bind:open={() => open, (value) => (open = pending ? true : value)}
  closeOnBack={!pending}
>
  <Dialog.Content class="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
    <Dialog.Header class="border-b p-4 pe-12 sm:px-6 sm:py-5 sm:pe-12">
      <Dialog.Title>{m.garage_model_dialog_title()}</Dialog.Title>
      <Dialog.Description>
        {current
          ? m.garage_model_dialog_description_has()
          : m.garage_model_dialog_description_none()}
      </Dialog.Description>
    </Dialog.Header>

    {#if current}
      <div class="border-b px-4 py-2 sm:px-6">
        <Tabs.Root bind:value={() => step, (value) => (step = value as Step)}>
          <Tabs.List class="w-full">
            <Tabs.Trigger value="file">{m.garage_model_tab_file()}</Tabs.Trigger
            >
            <Tabs.Trigger value="parts">
              {m.garage_model_tab_parts()}
            </Tabs.Trigger>
          </Tabs.List>
        </Tabs.Root>
      </div>
    {/if}

    <div
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4 sm:px-6 sm:py-5"
    >
      {#if notice}
        <div
          role="status"
          class="bg-muted/60 flex items-start gap-2 rounded-lg border p-3 text-sm"
        >
          <InfoIcon
            class="text-muted-foreground mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <p class="min-w-0 wrap-anywhere">{notice}</p>
        </div>
      {/if}

      {#if step === "parts" && current}
        <ModelPartsEditor
          {assetId}
          model={current}
          nodes={current.nodes}
          bind:parts={draft}
          {name}
          disabled={pending !== null}
        />
      {:else}
        <section class="flex flex-col gap-3" aria-labelledby="model-file-title">
          <h3 id="model-file-title" class="text-sm font-semibold">
            {m.garage_model_file_title()}
          </h3>
          {#if current}
            <div
              class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border p-3"
            >
              <span
                class="bg-muted text-muted-foreground flex size-10 shrink-0 items-center justify-center rounded-lg"
                aria-hidden="true"
              >
                <BoxIcon class="size-5" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium wrap-anywhere">
                  {current.filename}
                </p>
                <p class="text-muted-foreground text-xs tabular-nums">
                  {formatBytes(current.size)} · {m.garage_model_updated({
                    date: formatDateTime(current.updatedAt),
                  })}
                </p>
                <p class="text-muted-foreground text-xs">
                  {m.garage_model_nodes_assigned({
                    assigned: assignedCount(current.parts),
                    total: current.nodes.length,
                  })}
                </p>
              </div>
            </div>
          {:else}
            <p class="text-muted-foreground text-sm">
              {m.garage_model_none()}
            </p>
          {/if}

          <input
            bind:this={input}
            type="file"
            accept=".glb,model/gltf-binary"
            class="sr-only"
            tabindex="-1"
            aria-label={m.garage_model_input_label()}
            disabled={pending !== null}
            onchange={chosen}
          />
          <div class="flex flex-wrap gap-2">
            <Button
              size="lg"
              disabled={pending !== null}
              onclick={() => input?.click()}
            >
              {#if pending === "upload"}
                <LoaderCircleIcon
                  class="animate-spin"
                />{m.garage_model_uploading()}
              {:else}
                <UploadIcon />{current
                  ? m.garage_model_replace()
                  : m.garage_model_choose()}
              {/if}
            </Button>
            {#if current}
              <Button
                variant="outline"
                size="lg"
                disabled={pending !== null}
                onclick={() => (step = "parts")}
              >
                {m.garage_model_tab_parts()}
              </Button>
            {/if}
          </div>
        </section>

        <section
          class="bg-muted/40 flex flex-col gap-2 rounded-lg border p-3 text-sm"
          aria-labelledby="model-help-title"
        >
          <h3 id="model-help-title" class="font-semibold">
            {m.garage_model_help_title()}
          </h3>
          <p class="text-muted-foreground text-pretty">
            {m.garage_model_help_source()}
          </p>
          <ul class="text-muted-foreground list-disc ps-5">
            <li>{m.garage_model_help_format()}</li>
            <li>{m.garage_model_help_uncompressed()}</li>
            <li>{m.garage_model_help_embedded()}</li>
            <li>{m.garage_model_help_size()}</li>
          </ul>
        </section>
      {/if}
    </div>

    <div
      class="bg-background flex flex-col gap-3 border-t px-4 py-3 sm:px-6 sm:py-4"
    >
      <FormAlert message={error} />
      <Dialog.Footer class="flex-row flex-wrap-reverse gap-2 max-sm:*:flex-1">
        {#if step === "parts" && current}
          <Button
            variant="outline"
            size="lg"
            disabled={pending !== null}
            onclick={() => (open = false)}
          >
            {m.common_cancel()}
          </Button>
          <Button
            size="lg"
            disabled={pending !== null || !dirty}
            onclick={save}
          >
            {#if pending === "save"}
              <LoaderCircleIcon class="animate-spin" />{m.common_saving()}
            {:else}
              {m.garage_model_parts_save()}
            {/if}
          </Button>
        {:else}
          {#if current}
            <Button
              variant="outline"
              size="lg"
              class="text-destructive"
              disabled={pending !== null}
              onclick={() => (deleteOpen = true)}
            >
              <Trash2Icon />{m.garage_model_delete()}
            </Button>
          {/if}
          <Button
            variant="outline"
            size="lg"
            disabled={pending !== null}
            onclick={() => (open = false)}
          >
            {m.common_close()}
          </Button>
        {/if}
      </Dialog.Footer>
      {#if step === "parts" && dirty}
        <p class="text-muted-foreground text-xs">{m.garage_model_unsaved()}</p>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.garage_model_delete_title()}
  description={m.garage_model_delete_description({
    filename: current?.filename ?? "",
  })}
  confirmLabel={m.common_delete()}
  pendingLabel={m.common_deleting()}
  destructive
  onconfirm={remove}
/>
