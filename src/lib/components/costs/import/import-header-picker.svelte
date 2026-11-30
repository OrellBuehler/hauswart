<script lang="ts">
  import { m } from "#lib/paraglide/messages.js";

  /** No header row was found: the first rows of the sheet, one of which the person names as the header (or none). */
  let {
    rows,
    disabled = false,
    onpick,
  }: {
    rows: { row: number; cells: string[] }[];
    disabled?: boolean;
    onpick: (row: number) => void;
  } = $props();

  const itemClass =
    "hover:bg-accent/50 focus-visible:ring-ring/50 flex min-h-11 w-full min-w-0 items-baseline gap-3 rounded-md border px-3 py-2 text-start text-sm outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50";
</script>

<section class="flex flex-col gap-2" aria-labelledby="import-header-pick">
  <h3 id="import-header-pick" class="text-sm font-medium">
    {m.costs_import_header_pick()}
  </h3>
  {#if rows.length === 0}
    <p class="text-muted-foreground text-sm">{m.costs_import_header_empty()}</p>
  {:else}
    <ul class="flex flex-col gap-1.5">
      {#each rows as item (item.row)}
        {@const cells = item.cells.filter((cell) => cell.trim() !== "")}
        <li>
          <button
            type="button"
            class={itemClass}
            {disabled}
            onclick={() => onpick(item.row)}
          >
            <span class="text-muted-foreground shrink-0 text-xs tabular-nums">
              {m.costs_import_row_number({ row: item.row })}
            </span>
            <span class="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
              {cells.length > 0
                ? cells.join(" · ")
                : m.costs_import_header_row_empty()}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <button type="button" class={itemClass} {disabled} onclick={() => onpick(0)}>
    <span class="min-w-0 flex-1">{m.costs_import_header_none_hint()}</span>
  </button>
</section>
