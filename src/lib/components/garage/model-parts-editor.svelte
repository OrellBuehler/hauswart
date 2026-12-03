<script lang="ts">
  import SearchIcon from "@lucide/svelte/icons/search";
  import WandSparklesIcon from "@lucide/svelte/icons/wand-sparkles";
  import { tick } from "svelte";
  import {
    VEHICLE_MODEL_PARTS,
    type VehicleModelPart,
  } from "#lib/api/enums.ts";
  import type {
    VehicleModel,
    VehicleModelParts,
  } from "#lib/api/schemas/vehicle-models.ts";
  import CarViewer from "#lib/components/garage/car-viewer.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { modelPartLabel } from "#lib/garage/model-labels.ts";
  import {
    applyGuess,
    assignedCount,
    assignNode,
    partCounts,
  } from "#lib/garage/model-parts.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /** How many rows of the list are drawn at first, and how many more each "show more" adds. */
  const PAGE = 50;

  /**
   * Assigns the nodes of a model to the parts of the car: the model on the one side, the list of its nodes with
   * a part for each on the other. Hovering a row makes its node stand out in the view, and a click on the model
   * selects the node in the list. `parts` is the draft: nothing is saved here.
   */
  let {
    assetId,
    model,
    nodes,
    parts = $bindable(),
    name,
    disabled = false,
  }: {
    assetId: string;
    model: Pick<VehicleModel, "filename" | "size" | "sha256">;
    /** The names of the nodes of the model, in file order. */
    nodes: readonly string[];
    parts: VehicleModelParts;
    /** The car's name, for the label of the view. */
    name: string;
    disabled?: boolean;
  } = $props();

  let query = $state("");
  let limit = $state(PAGE);
  let selected = $state<string | null>(null);
  let hoveredNode = $state<string | null>(null);
  let suggestion = $state("");
  let list = $state<HTMLElement>();

  const needle = $derived(query.trim().toLowerCase());
  const filtered = $derived(
    needle
      ? nodes.filter((node) => node.toLowerCase().includes(needle))
      : nodes,
  );
  const shown = $derived(filtered.slice(0, limit));
  const partByNode = $derived(
    new Map(
      VEHICLE_MODEL_PARTS.flatMap((part) =>
        parts[part].map((node) => [node, part] as const),
      ),
    ),
  );
  const counts = $derived(partCounts(parts));
  const assigned = $derived(assignedCount(parts));
  const highlight = $derived(hoveredNode ?? selected);

  const options = $derived([
    { value: "", label: m.garage_model_part_none() },
    ...VEHICLE_MODEL_PARTS.map((part) => ({
      value: part,
      label: modelPartLabel(part),
    })),
  ]);

  $effect(() => {
    void needle;
    limit = PAGE;
  });

  function assign(node: string, value: string) {
    parts = assignNode(
      parts,
      node,
      value === "" ? null : (value as VehicleModelPart),
    );
    suggestion = "";
  }

  function suggest() {
    const next = applyGuess(parts, nodes);
    const added = assignedCount(next) - assigned;
    parts = next;
    suggestion =
      added > 0
        ? m.garage_model_suggest_added({ count: added })
        : m.garage_model_suggest_none();
  }

  /** A click on the model: the node is selected and brought into view in the list. */
  async function picked(node: string | null) {
    selected = node;
    if (node === null) return;
    let index = filtered.indexOf(node);
    if (index === -1) {
      query = "";
      await tick();
      index = nodes.indexOf(node);
    }
    if (index >= limit) limit = index + 1;
    await tick();
    const row = [...(list?.children ?? [])].find(
      (item) => (item as HTMLElement).dataset.node === node,
    );
    row?.scrollIntoView({ block: "nearest" });
  }
</script>

<div class="flex flex-col gap-3 md:grid md:grid-cols-2 md:gap-5">
  <!-- Below md the wrapper leaves no box of its own, so the view sticks within the whole editor and stays in sight while the list scrolls; the negative top and margin and the padding cancel the dialog body's padding, which a sticky box would otherwise leave uncovered above it. -->
  <div class="min-w-0 max-md:contents">
    <div
      class="bg-background sticky top-0 z-10 -mx-4 px-4 pb-2 max-md:-top-4 max-md:-mt-4 max-md:pt-4 sm:-mx-6 sm:px-6 sm:max-md:-top-5 sm:max-md:-mt-5 sm:max-md:pt-5 md:mx-0 md:px-0 md:pb-0"
    >
      <div
        class="bg-muted/40 relative aspect-[2/1] overflow-hidden rounded-lg border md:aspect-[16/10]"
      >
        <CarViewer
          {assetId}
          {model}
          {parts}
          {highlight}
          {name}
          onpick={(node) => void picked(node)}
        />
      </div>
    </div>
  </div>

  <div class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button variant="outline" size="sm" {disabled} onclick={suggest}>
        <WandSparklesIcon />{m.garage_model_suggest()}
      </Button>
      <p class="text-muted-foreground text-xs" aria-live="polite">
        {suggestion}
      </p>
    </div>

    <ul
      class="flex flex-wrap gap-1.5"
      aria-label={m.garage_model_counts_aria()}
    >
      {#each VEHICLE_MODEL_PARTS as part (part)}
        <li>
          <Badge variant={counts[part] > 0 ? "secondary" : "outline"}>
            {modelPartLabel(part)}
            <span class="tabular-nums">{counts[part]}</span>
          </Badge>
        </li>
      {/each}
    </ul>

    <div class="relative">
      <SearchIcon
        class="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
      <Input
        type="search"
        class="h-10 ps-9 text-base md:text-sm"
        placeholder={m.garage_model_nodes_search()}
        aria-label={m.garage_model_nodes_search()}
        autocomplete="off"
        bind:value={query}
      />
    </div>
    <p class="text-muted-foreground text-xs tabular-nums">
      {m.garage_model_nodes_summary({
        assigned,
        total: nodes.length,
        shown: filtered.length,
      })}
    </p>

    {#if filtered.length === 0}
      <p
        class="text-muted-foreground rounded-lg border px-3 py-6 text-center text-sm"
      >
        {m.garage_model_nodes_none()}
      </p>
    {:else}
      <ul bind:this={list} class="divide-y rounded-lg border">
        {#each shown as node, index (node)}
          <li
            data-node={node}
            class={cn(
              "grid grid-cols-[minmax(0,1fr)_9.5rem] items-center gap-2 px-3 py-1",
              node === selected && "bg-accent",
            )}
            onpointerenter={() => (hoveredNode = node)}
            onpointerleave={() => (hoveredNode = null)}
            onfocusin={() => (hoveredNode = node)}
            onfocusout={() => (hoveredNode = null)}
          >
            <button
              type="button"
              id="model-node-{index}"
              aria-pressed={node === selected}
              class="focus-visible:ring-ring/50 min-h-9 rounded-sm py-1 text-start text-sm wrap-anywhere outline-none focus-visible:ring-[3px]"
              onclick={() => (selected = selected === node ? null : node)}
            >
              {node}
            </button>
            <OptionSelect
              value={partByNode.get(node) ?? ""}
              {options}
              {disabled}
              describedby="model-node-{index}"
              onchange={(value) => assign(node, value)}
            />
          </li>
        {/each}
      </ul>
      {#if filtered.length > shown.length}
        <Button variant="outline" onclick={() => (limit += PAGE)}>
          {m.garage_model_nodes_more({
            count: Math.min(PAGE, filtered.length - shown.length),
          })}
        </Button>
      {/if}
    {/if}
  </div>
</div>
