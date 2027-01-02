<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api/browser.ts";
  import type { CostCategory } from "#lib/api/enums.ts";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import {
    groupCategories,
    loadRecentCategories,
    rankCategories,
    type CategoryHistory,
  } from "#lib/costs/categories.ts";
  import { categoryIcons, categoryLabels } from "#lib/costs/labels.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { getLocale } from "#lib/paraglide/runtime.js";

  let {
    value = $bindable(""),
    bookId,
    taxRelevant = false,
    ...rest
  }: {
    id: string;
    value?: CostCategory | "";
    /** The book the entry goes to: what was used there stands first. */
    bookId: string;
    taxRelevant?: boolean | undefined;
    disabled?: boolean;
    invalid?: boolean;
    describedby?: string | undefined;
    onchange?: (category: string) => void;
  } = $props();

  let history = $state.raw<CategoryHistory[]>([]);
  onMount(() => {
    void loadRecentCategories(api).then((rows) => (history = rows));
  });

  const options = $derived.by(() => {
    const { frequent, others } = groupCategories(
      rankCategories(history, { bookId, taxRelevant }),
      (category) => categoryLabels[category](),
      getLocale(),
    );
    const option = (group: string) => (category: CostCategory) => ({
      value: category,
      label: categoryLabels[category](),
      icon: categoryIcons[category],
      group,
    });
    return [
      ...frequent.map(option(m.cost_category_frequent())),
      ...others.map(option(m.cost_category_others())),
    ];
  });
</script>

<OptionSelect
  bind:value={() => value, (next) => (value = next as CostCategory)}
  {options}
  placeholder={m.cost_category_choose()}
  {...rest}
/>
