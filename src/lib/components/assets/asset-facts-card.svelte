<script lang="ts">
  import FileCheckIcon from "@lucide/svelte/icons/file-check";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import { warrantyStatus } from "#lib/assets/warranty.ts";
  import NoteText from "#lib/components/markdown/note-text.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import WarrantyBadge from "./warranty-badge.svelte";

  let {
    asset,
    today,
  }: {
    asset: Asset;
    /** The household's today, for the state of the warranty. */
    today: string;
  } = $props();

  const isPlant = $derived(asset.kind === "plant");
  const warranty = $derived(warrantyStatus(asset, today));

  /** An unknown warranty and "not on the emergency page" say nothing, so they are left out like every empty field. */
  const showWarranty = $derived(!isPlant && warranty.status !== "unknown");
  const facts = $derived(
    (
      [
        [m.asset_category(), asset.category],
        [m.asset_manufacturer(), asset.manufacturer],
        [m.asset_model(), asset.model],
        [m.asset_serial(), asset.serialNumber],
        [m.asset_barcode(), asset.barcode],
        [m.asset_species(), asset.species],
        [m.asset_light(), asset.light],
        [m.asset_water_notes(), asset.waterNotes],
        [
          m.asset_purchase_date(),
          asset.purchaseDate ? formatDay(asset.purchaseDate) : null,
        ],
        [
          m.asset_installed_date(),
          asset.installedDate ? formatDay(asset.installedDate) : null,
        ],
        [
          m.asset_expected_life_label(),
          asset.expectedLifeYears
            ? m.asset_expected_life_years({ count: asset.expectedLifeYears })
            : null,
        ],
        [
          m.asset_replacement_cost_label(),
          asset.replacementCostMinor != null && asset.replacementCostCurrency
            ? formatMoney(
                asset.replacementCostMinor,
                asset.replacementCostCurrency,
              )
            : null,
        ],
      ] as const
    ).flatMap(([label, value]) => (value ? [[label, value] as const] : [])),
  );
  const hasFacts = $derived(
    showWarranty || facts.length > 0 || asset.showOnEmergency,
  );
</script>

{#if hasFacts || asset.notes}
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.asset_facts_title()}</Card.Title>
    </Card.Header>
    <Card.Content class="flex flex-col gap-5">
      {#if hasFacts}
        <dl
          class="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm sm:gap-x-6"
        >
          {#if showWarranty}
            <dt class="text-muted-foreground">{m.asset_warranty()}</dt>
            <dd class="flex flex-col items-start gap-1">
              <WarrantyBadge info={warranty} />
              {#if asset.warrantySource === "document" && (asset.warrantyUntil || asset.warrantyExtendedUntil)}
                <span
                  class="text-muted-foreground flex items-center gap-1.5 text-xs"
                >
                  <FileCheckIcon class="size-3.5" aria-hidden="true" />
                  {m.asset_warranty_from_document()}
                </span>
              {/if}
              {#if asset.warrantyUntil && asset.warrantyExtendedUntil}
                <span class="text-muted-foreground text-xs">
                  {m.asset_warranty_detail({
                    until: formatDay(asset.warrantyUntil),
                    extended: formatDay(asset.warrantyExtendedUntil),
                  })}
                </span>
              {/if}
            </dd>
          {/if}
          {#each facts as [label, value] (label)}
            <dt class="text-muted-foreground">{label}</dt>
            <dd class="font-medium wrap-anywhere whitespace-pre-line">
              {value}
            </dd>
          {/each}
          {#if asset.showOnEmergency}
            <dt class="text-muted-foreground">{m.asset_emergency_short()}</dt>
            <dd class="font-medium">{m.common_yes()}</dd>
          {/if}
        </dl>
      {/if}
      {#if asset.notes}
        <div class={hasFacts ? "border-t pt-4" : ""}>
          <h3 class="text-muted-foreground mb-1.5 text-sm">
            {m.asset_notes()}
          </h3>
          <NoteText html={asset.notesHtml} text={asset.notes} />
        </div>
      {/if}
    </Card.Content>
  </Card.Root>
{/if}
