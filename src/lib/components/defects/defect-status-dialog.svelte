<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import type { DefectStatus } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Defect } from "#lib/api/schemas/defects.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { statusLabels } from "#lib/defects/labels.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";

  let {
    open = $bindable(false),
    defect,
    target,
    today,
  }: {
    open?: boolean;
    defect: Defect;
    target: DefectStatus;
    today: string;
  } = $props();

  let date = $state("");
  let note = $state("");
  let resolution = $state("");
  let opened = $state("");

  const reopening = $derived(
    target === "open" &&
      (defect.status === "fixed" || defect.status === "rejected"),
  );

  $effect(() => {
    if (!open) return;
    date = target === "reported" ? (defect.reportedOn ?? today) : today;
    note = "";
    resolution = defect.resolutionMd;
    opened = untrack(snapshot);
  });

  function snapshot() {
    return JSON.stringify([date, note, resolution]);
  }
  const dirty = $derived(open && snapshot() !== opened);

  const title = $derived(
    reopening
      ? m.defect_dialog_reopen_title()
      : {
          open: m.defect_dialog_back_title(),
          reported: m.defect_dialog_reported_title(),
          in_progress: m.defect_dialog_in_progress_title(),
          fixed: m.defect_dialog_fixed_title(),
          rejected: m.defect_dialog_rejected_title(),
        }[target],
  );
  const description = $derived(
    reopening
      ? m.defect_dialog_reopen_description()
      : {
          open: m.defect_dialog_back_description(),
          reported: m.defect_dialog_reported_description(),
          in_progress: m.defect_dialog_in_progress_description(),
          fixed: m.defect_dialog_fixed_description(),
          rejected: m.defect_dialog_rejected_description(),
        }[target],
  );
  const submitLabel = $derived(
    reopening
      ? m.defect_action_reopen()
      : {
          open: m.defect_action_back_to_open(),
          reported: m.defect_action_reported(),
          in_progress: m.defect_action_in_progress(),
          fixed: m.defect_action_fixed(),
          rejected: m.defect_action_rejected(),
        }[target],
  );

  async function submit(): Promise<string | void> {
    if ((target === "reported" || target === "fixed") && !date) {
      return m.field_required();
    }
    if (date > today && (target === "reported" || target === "fixed")) {
      return m.defect_dialog_future();
    }
    const text = target === "fixed" ? resolution.trim() : note.trim();
    await api.call(endpoints.defectsStatus, {
      params: { id: defect.id },
      body: {
        status: target,
        ...(text ? { note: text } : {}),
        ...(target === "reported" ? { reportedOn: date } : {}),
        ...(target === "fixed" ? { fixedOn: date } : {}),
      },
    });
    if (target === "fixed" && text !== defect.resolutionMd.trim()) {
      try {
        await api.call(endpoints.defectsUpdate, {
          params: { id: defect.id },
          body: { resolutionMd: text },
        });
      } catch (err) {
        toast.error(
          m.defect_resolution_failed({ error: apiErrorMessage(err) }),
        );
      }
    }
    toast.success(m.defect_status_toast({ status: statusLabels[target]() }));
    await invalidateAfterOverlay();
  }
</script>

<FormDialog
  bind:open
  {title}
  {description}
  {submitLabel}
  onsubmit={submit}
  {dirty}
>
  {#if target === "reported" || target === "fixed"}
    <div class="flex flex-col gap-2">
      <Label for="status-date">
        {target === "reported"
          ? m.defect_dialog_reported_on()
          : m.defect_dialog_fixed_on()}
      </Label>
      <Input
        id="status-date"
        type="date"
        required
        max={today}
        min={defect.discoveredOn}
        bind:value={date}
        class="h-10"
      />
    </div>
  {/if}
  {#if target === "fixed"}
    <div class="flex flex-col gap-2">
      <Label for="status-resolution">
        {m.defect_resolution()}
        <span class="text-muted-foreground font-normal">
          ({m.common_optional()})
        </span>
      </Label>
      <Textarea
        id="status-resolution"
        aria-describedby="status-resolution-hint"
        rows={4}
        maxlength={50000}
        placeholder={m.defect_resolution_placeholder()}
        bind:value={resolution}
      />
      <p
        id="status-resolution-hint"
        class="text-muted-foreground text-xs text-pretty"
      >
        {m.common_markdown_hint()}
      </p>
    </div>
  {:else}
    <div class="flex flex-col gap-2">
      <Label for="status-note">
        {m.defect_dialog_note()}
        <span class="text-muted-foreground font-normal">
          ({m.common_optional()})
        </span>
      </Label>
      <Textarea
        id="status-note"
        aria-describedby="status-note-hint"
        rows={3}
        maxlength={10000}
        bind:value={note}
      />
      <p
        id="status-note-hint"
        class="text-muted-foreground text-xs text-pretty"
      >
        {m.common_markdown_hint()}
      </p>
    </div>
  {/if}
</FormDialog>
