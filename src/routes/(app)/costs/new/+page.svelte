<script lang="ts">
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import CameraIcon from "@lucide/svelte/icons/camera";
  import LockKeyholeIcon from "@lucide/svelte/icons/lock-keyhole";
  import { resolve } from "$app/paths";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import CostForm from "#lib/components/costs/cost-form.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const canWrite = $derived(data.scopes.includes("costs:write"));
</script>

<svelte:head>
  <title>{m.cost_new()} · {m.app_name()}</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
  <div class="flex flex-col gap-4">
    <Button
      href={resolve("costs")}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />{m.nav_costs()}
    </Button>
    <PageHeader title={m.cost_new()}>
      {#snippet actions()}
        {#if canWrite}
          <Button href={resolve("costs/receipts/new")} variant="outline">
            <CameraIcon />{m.cost_new_receipt_only()}
          </Button>
        {/if}
      {/snippet}
    </PageHeader>
  </div>
  {#if canWrite}
    <CostForm
      rooms={data.rooms}
      assets={data.assets}
      defects={data.defects}
      people={data.people}
      books={data.books}
      tags={data.tags}
      financeConnected={data.financeConnected}
      rates={data.rates}
      currency={data.currency}
      today={data.today}
      currentUserId={data.user.id}
      defaults={data.defaults}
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
