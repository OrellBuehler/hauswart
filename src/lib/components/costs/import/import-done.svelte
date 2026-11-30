<script lang="ts">
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import InfoIcon from "@lucide/svelte/icons/info";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { doneWording } from "#lib/costs/import-page.ts";
  import { m } from "#lib/paraglide/messages.js";

  /**
   * What booking wrote. A file whose rows were all booked before says so as such, not as a failure; after a booking whose
   * answer got lost, rows the first attempt booked count as booked.
   */
  let {
    result,
    costsHref,
    currentYear,
    afterLostAnswer = false,
    onagain,
  }: {
    result: CostImportResult;
    /** The costs list of the book the rows went to, on the latest year booked (`bookedListQuery`). */
    costsHref: string;
    /** The current year in the household's zone: the one the list opens on. */
    currentYear: number;
    /** An earlier attempt to book got no answer, so this one may find its rows booked already. */
    afterLostAnswer?: boolean;
    onagain: () => void;
  } = $props();

  const wording = $derived(doneWording(result, afterLostAnswer, currentYear));
  const Icon = $derived(wording.wrote ? CircleCheckIcon : InfoIcon);
</script>

<Card.Root>
  <Card.Header class="flex flex-row items-start gap-3">
    <Icon
      class={wording.wrote
        ? "text-success mt-0.5 size-6 shrink-0"
        : "text-muted-foreground mt-0.5 size-6 shrink-0"}
      aria-hidden="true"
    />
    <div class="flex min-w-0 flex-col gap-1.5">
      <Card.Title role="status">{wording.title}</Card.Title>
      <Card.Description class="text-pretty"
        >{wording.description}</Card.Description
      >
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
