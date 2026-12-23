<script lang="ts">
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import LockKeyholeIcon from "@lucide/svelte/icons/lock-keyhole";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import QuickEntry from "#lib/components/costs/quick-entry.svelte";
  import QuickReceipt from "#lib/components/costs/quick-receipt.svelte";
  import Segmented from "#lib/components/tasks/segmented.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import {
    parseQuickMode,
    parseReceiptKind,
    type QuickMode,
  } from "#lib/costs/quick.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { fuelLogHref } from "#lib/vehicles/links.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const canWrite = $derived(data.scopes.includes("costs:write"));

  // `?mode=receipt` (the home screen shortcut) opens on the receipt; a mode chosen here holds until the address changes.
  const urlMode = $derived(parseQuickMode(page.url.searchParams.get("mode")));
  let chosen = $state<QuickMode | null>(null);
  const mode = $derived(chosen ?? urlMode);
  $effect(() => {
    void urlMode;
    chosen = null;
  });

  const requestedBook = $derived(page.url.searchParams.get("book"));

  // `?mode=receipt&kind=fuel&asset=<id>` comes from a car's fuel log: the form starts with that car and leads back to it.
  const requestedKind = $derived(
    parseReceiptKind(page.url.searchParams.get("kind")),
  );
  const fromCarId = $derived.by(() => {
    const id = page.url.searchParams.get("asset");
    if (urlMode !== "receipt" || requestedKind !== "fuel_receipt") return null;
    const car = data.assets.find((a) => a.id === id && a.kind === "vehicle");
    return car?.id ?? null;
  });

  const modeOptions = $derived([
    { value: "expense" as const, label: m.quick_mode_expense() },
    { value: "receipt" as const, label: m.quick_mode_receipt() },
  ]);
</script>

<svelte:head>
  <title>{m.quick_title()} · {m.nav_costs()} · {m.app_name()}</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-xl flex-col gap-5">
  <div class="max-md:hidden">
    <a
      href={fromCarId ? fuelLogHref(fromCarId) : resolve("costs")}
      class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 -ms-1 inline-flex min-h-10 items-center gap-1.5 rounded px-1 text-sm outline-none focus-visible:ring-[3px]"
    >
      <ArrowLeftIcon class="size-4" aria-hidden="true" />
      {fromCarId ? m.fuel_receipt_back() : m.cost_back()}
    </a>
  </div>

  <header class="min-w-0">
    <h1
      class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere md:text-3xl"
    >
      {m.quick_title()}
    </h1>
    <p class="text-muted-foreground mt-1 text-sm text-pretty max-md:hidden">
      {m.quick_description()}
    </p>
  </header>

  {#if !canWrite}
    <EmptyState
      icon={LockKeyholeIcon}
      title={m.quick_forbidden_title()}
      description={m.quick_forbidden_body()}
    >
      {#snippet actions()}
        <Button href={resolve("costs")}>{m.cost_back()}</Button>
      {/snippet}
    </EmptyState>
  {:else}
    <Segmented
      options={modeOptions}
      value={mode}
      label={m.quick_mode_label()}
      onchange={(next) => (chosen = next)}
    />

    <!-- Both stay mounted so that switching back does not lose what was typed. -->
    <div hidden={mode !== "expense"}>
      <QuickEntry
        books={data.books}
        people={data.people}
        assets={data.assets}
        tags={data.tags}
        financeConnected={data.financeConnected}
        currency={data.currency}
        today={data.today}
        currentUserId={data.user.id}
        {requestedBook}
      />
    </div>
    <div hidden={mode !== "receipt"}>
      <QuickReceipt
        books={data.books}
        assets={data.assets}
        today={data.today}
        {requestedKind}
        {fromCarId}
        active={mode === "receipt"}
      />
    </div>
  {/if}
</div>
