<script lang="ts">
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import InfoIcon from "@lucide/svelte/icons/info";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { m } from "#lib/paraglide/messages.js";

  /** What booking wrote; a file whose rows were all booked before says so as such, not as a failure. */
  let {
    result,
    costsHref,
    onagain,
  }: {
    result: CostImportResult;
    /** The costs list of the book the rows went to. */
    costsHref: string;
    onagain: () => void;
  } = $props();

  const booked = $derived(
    result.booked ?? { entries: 0, payments: 0, tagsCreated: 0 },
  );
  const wrote = $derived(booked.entries + booked.payments > 0);
  const what = $derived(
    booked.payments > 0
      ? m.costs_import_and({
          a: m.costs_import_n_entries({ count: booked.entries }),
          b: m.costs_import_n_payments({ count: booked.payments }),
        })
      : m.costs_import_n_entries({ count: booked.entries }),
  );
  const Icon = $derived(wrote ? CircleCheckIcon : InfoIcon);
</script>

<Card.Root>
  <Card.Header class="flex flex-row items-start gap-3">
    <Icon
      class={wrote
        ? "text-success mt-0.5 size-6 shrink-0"
        : "text-muted-foreground mt-0.5 size-6 shrink-0"}
      aria-hidden="true"
    />
    <div class="flex min-w-0 flex-col gap-1.5">
      <Card.Title role="status">
        {wrote
          ? m.costs_import_done_title({ what })
          : m.costs_import_done_nothing_title()}
      </Card.Title>
      <Card.Description class="text-pretty">
        {#if wrote}
          {booked.tagsCreated > 0
            ? m.costs_import_done_tags({ count: booked.tagsCreated })
            : m.costs_import_done_hint()}
        {:else if result.counts.alreadyImported > 0}
          {m.costs_import_done_already({
            count: result.counts.alreadyImported,
          })}
        {:else}
          {m.costs_import_done_nothing()}
        {/if}
      </Card.Description>
    </div>
  </Card.Header>
  <Card.Footer class="flex flex-wrap gap-2">
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the page resolves the address -->
    <Button href={costsHref}>{m.costs_import_done_open()}</Button>
    <Button type="button" variant="outline" onclick={onagain}>
      {m.costs_import_again()}
    </Button>
  </Card.Footer>
</Card.Root>
