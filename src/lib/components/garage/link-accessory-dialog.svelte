<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { fetchAll } from "#lib/api/fetch-all.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import PickerList from "#lib/components/app/picker-list.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { candidateDetail, linkCandidates } from "#lib/garage/accessories.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    open = $bindable(false),
    vehicle,
    onlinked,
  }: {
    open?: boolean;
    /** The car the chosen asset will belong to. */
    vehicle: { id: string; name: string };
    onlinked: () => void | Promise<void>;
  } = $props();

  let assets = $state.raw<Asset[]>([]);
  let loading = $state(false);
  let loadError = $state<string | undefined>();
  let assetId = $state("");
  /** Answers of an older read must not replace a newer one (the dialog opened again meanwhile). */
  let run = 0;

  const candidates = $derived(linkCandidates(assets, vehicle.id));
  const items = $derived(
    candidates.map((asset) => ({
      value: asset.id,
      label: asset.name,
      detail: candidateDetail(asset),
    })),
  );
  const chosen = $derived(candidates.find((asset) => asset.id === assetId));

  $effect(() => {
    if (!open) return;
    assetId = "";
    void load();
  });

  async function load() {
    const mine = ++run;
    loading = true;
    loadError = undefined;
    try {
      const all = await fetchAll((cursor) =>
        api.call(endpoints.assetsList, { query: { cursor, limit: 200 } }),
      );
      if (mine === run) assets = all;
    } catch (err) {
      if (mine === run) loadError = apiErrorMessage(err);
    } finally {
      if (mine === run) loading = false;
    }
  }

  async function submit(): Promise<string | void> {
    if (!chosen) return m.garage_accessory_link_choose();
    await api.call(endpoints.assetsUpdate, {
      params: { id: chosen.id },
      body: { parentAssetId: vehicle.id },
    });
    toast.success(
      m.garage_accessory_linked_toast({
        name: chosen.name,
        vehicle: vehicle.name,
      }),
    );
    await onlinked();
  }
</script>

<FormDialog
  bind:open
  title={m.garage_accessory_link_title()}
  description={m.garage_accessory_link_description({ vehicle: vehicle.name })}
  submitLabel={m.garage_accessory_link_submit()}
  pendingLabel={m.common_saving()}
  onsubmit={submit}
>
  {#if loading}
    <p class="text-muted-foreground flex items-center gap-2 text-sm">
      <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" />
      {m.common_loading()}
    </p>
  {:else if loadError}
    <FormAlert message={loadError} />
    <Button type="button" variant="outline" onclick={load}>
      {m.common_retry()}
    </Button>
  {:else}
    <PickerList
      id="link-accessory-list"
      {items}
      bind:value={assetId}
      label={m.garage_accessory_link_list()}
      emptyText={m.garage_accessory_link_empty()}
    />
    {#if chosen?.parentAssetName}
      <p class="text-muted-foreground -mt-3 text-xs text-pretty" role="status">
        {m.garage_accessory_move_hint({
          name: chosen.name,
          from: chosen.parentAssetName,
          to: vehicle.name,
        })}
      </p>
    {/if}
  {/if}
</FormDialog>
