<script lang="ts">
  import ArrowRightLeftIcon from "@lucide/svelte/icons/arrow-right-left";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import EllipsisIcon from "@lucide/svelte/icons/ellipsis";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import ListChecksIcon from "@lucide/svelte/icons/list-checks";
  import RepeatIcon from "@lucide/svelte/icons/repeat";
  import TrendingUpIcon from "@lucide/svelte/icons/trending-up";
  import UploadIcon from "@lucide/svelte/icons/upload";
  import { resolve } from "$app/paths";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { m } from "#lib/paraglide/messages.js";

  /** What the costs page offers besides reading and adding entries: rarely used, so it sits in one menu. */
  let {
    year,
    csvHref,
    csvHint,
    importHref,
    onselect,
    onmoveasset,
  }: {
    year: number;
    csvHref: string;
    /** What the CSV file contains (the year, the book and the tag on screen). */
    csvHint: string;
    /** The resolved address of the import; left out where nothing can be imported. */
    importHref?: string | undefined;
    /** Starts picking entries to move; left out while there is nothing to pick. */
    onselect?: (() => void) | undefined;
    /** Moves every entry of the device on screen; left out without one. */
    onmoveasset?: (() => void) | undefined;
  } = $props();
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="outline"
        size="lg"
        class="max-md:w-10 max-md:px-0"
        aria-label={m.costs_more_menu()}
      >
        <EllipsisIcon />
        <span class="max-md:hidden" aria-hidden="true">{m.nav_more()}</span>
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content align="end" class="max-w-80 min-w-56">
    <DropdownMenu.Item class="min-h-10">
      {#snippet child({ props })}
        <a href={resolve("costs/forecast")} {...props}>
          <TrendingUpIcon />
          {m.costs_forecast()}
        </a>
      {/snippet}
    </DropdownMenu.Item>
    <DropdownMenu.Item class="min-h-10">
      {#snippet child({ props })}
        <a href={resolve("costs/budgets")} {...props}>
          <GaugeIcon />
          {m.costs_budgets()}
        </a>
      {/snippet}
    </DropdownMenu.Item>
    <DropdownMenu.Item class="min-h-10">
      {#snippet child({ props })}
        <a href={resolve("costs/recurring")} {...props}>
          <RepeatIcon />
          {m.costs_recurring()}
        </a>
      {/snippet}
    </DropdownMenu.Item>
    <DropdownMenu.Separator />
    <!-- eslint-disable svelte/no-navigation-without-resolve -- the page hands over the resolved addresses -->
    <DropdownMenu.Item class="min-h-10 items-start">
      {#snippet child({ props })}
        <a href={csvHref} download data-sveltekit-reload {...props}>
          <DownloadIcon class="mt-0.5" />
          <span class="flex min-w-0 flex-col">
            {m.costs_csv({ year })}
            <span class="text-muted-foreground text-xs text-pretty">
              {csvHint}
            </span>
          </span>
        </a>
      {/snippet}
    </DropdownMenu.Item>
    {#if importHref}
      <DropdownMenu.Item class="min-h-10">
        {#snippet child({ props })}
          <a href={importHref} {...props}>
            <UploadIcon />
            {m.costs_import_open()}
          </a>
        {/snippet}
      </DropdownMenu.Item>
    {/if}
    <!-- eslint-enable svelte/no-navigation-without-resolve -->
    {#if onselect || onmoveasset}
      <DropdownMenu.Separator />
      {#if onselect}
        <DropdownMenu.Item class="min-h-10" onSelect={onselect}>
          <ListChecksIcon />
          {m.costs_select_entries()}
        </DropdownMenu.Item>
      {/if}
      {#if onmoveasset}
        <DropdownMenu.Item class="min-h-10" onSelect={onmoveasset}>
          <ArrowRightLeftIcon />
          {m.costs_move_asset()}
        </DropdownMenu.Item>
      {/if}
    {/if}
  </DropdownMenu.Content>
</DropdownMenu.Root>
