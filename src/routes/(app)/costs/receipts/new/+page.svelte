<script lang="ts">
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import LockKeyholeIcon from "@lucide/svelte/icons/lock-keyhole";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import ReceiptForm from "#lib/components/costs/receipt-form.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { parseReceiptKind } from "#lib/costs/receipt-form.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { fuelLogHref } from "#lib/vehicles/links.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const canWrite = $derived(data.scopes.includes("costs:write"));

  // `?kind=fuel&asset=<id>` comes from a car's fuel log: the form starts with that car and leads back to it.
  const requestedKind = $derived(
    parseReceiptKind(page.url.searchParams.get("kind")),
  );
  const fromCarId = $derived.by(() => {
    if (requestedKind !== "fuel_receipt") return null;
    const id = page.url.searchParams.get("asset");
    const car = data.assets.find((a) => a.id === id && a.kind === "vehicle");
    return car?.id ?? null;
  });
</script>

<svelte:head>
  <title>{m.receipts_submit()} · {m.nav_costs()} · {m.app_name()}</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
  <div class="flex flex-col gap-4">
    <Button
      href={fromCarId ? fuelLogHref(fromCarId) : resolve("costs/receipts")}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />
      {fromCarId ? m.fuel_receipt_back() : m.receipts_title()}
    </Button>
    <PageHeader title={m.receipts_submit()} />
  </div>
  {#if canWrite}
    <ReceiptForm
      books={data.books}
      assets={data.assets}
      today={data.today}
      {requestedKind}
      {fromCarId}
    />
  {:else}
    <EmptyState
      icon={LockKeyholeIcon}
      title={m.quick_forbidden_title()}
      description={m.quick_forbidden_body()}
    >
      {#snippet actions()}
        <Button href={resolve("costs")}>{m.cost_back()}</Button>
      {/snippet}
    </EmptyState>
  {/if}
</div>
