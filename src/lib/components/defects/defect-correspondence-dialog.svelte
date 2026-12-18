<script lang="ts">
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";

  let {
    open = $bindable(false),
    defectId,
  }: { open?: boolean; defectId: string } = $props();

  let body = $state("");
  let reference = $state("");

  $effect(() => {
    if (!open) return;
    body = "";
    reference = "";
  });

  const dirty = $derived(open && (body !== "" || reference !== ""));

  async function submit(): Promise<string | void> {
    if (body.trim() === "") return m.field_required();
    await api.call(endpoints.defectsAddEvent, {
      params: { id: defectId },
      body: {
        type: "correspondence",
        bodyMd: body,
        ...(reference.trim() ? { externalRef: reference } : {}),
      },
    });
    toast.success(m.defect_correspondence_toast());
    await invalidateAfterOverlay();
  }
</script>

<FormDialog
  bind:open
  title={m.defect_correspondence_title()}
  description={m.defect_correspondence_description()}
  submitLabel={m.defect_correspondence_submit()}
  onsubmit={submit}
  {dirty}
>
  <div class="flex flex-col gap-2">
    <Label for="corr-body">{m.defect_correspondence_body()}</Label>
    <Textarea
      id="corr-body"
      aria-describedby="corr-body-hint"
      rows={4}
      required
      maxlength={10000}
      placeholder={m.defect_correspondence_placeholder()}
      bind:value={body}
    />
    <p id="corr-body-hint" class="text-muted-foreground text-xs text-pretty">
      {m.common_markdown_hint()}
    </p>
  </div>
  <div class="flex flex-col gap-2">
    <Label for="corr-ref">
      {m.defect_correspondence_reference()}
      <span class="text-muted-foreground font-normal">
        ({m.common_optional()})
      </span>
    </Label>
    <Input
      id="corr-ref"
      class="h-10"
      maxlength={255}
      autocomplete="off"
      bind:value={reference}
    />
    <p class="text-muted-foreground text-xs">
      {m.defect_correspondence_reference_hint()}
    </p>
  </div>
</FormDialog>
