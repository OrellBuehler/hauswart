<script lang="ts">
  import type { Component } from "svelte";
  import * as Select from "#lib/components/ui/select/index.js";
  import { cn } from "#lib/utils.ts";

  type Option = {
    value: string;
    label: string;
    icon?: Component;
    /** What the closed field shows in place of the label, where there is no room for it. */
    short?: string;
    /** The heading the option stands under; options of one group follow each other. */
    group?: string;
  };

  let {
    id,
    label,
    value = $bindable(""),
    options,
    placeholder = "",
    disabled = false,
    invalid = false,
    describedby,
    class: className,
    onchange,
  }: {
    id?: string;
    /** The accessible name where no `Label` names the control on screen; the chosen option is added to it. */
    label?: string | undefined;
    value?: string;
    options: Option[];
    placeholder?: string;
    disabled?: boolean;
    invalid?: boolean;
    describedby?: string | undefined;
    class?: string;
    onchange?: (value: string) => void;
  } = $props();

  const current = $derived(options.find((o) => o.value === value));
  const groups = $derived.by(() => {
    const found: { name: string | undefined; options: Option[] }[] = [];
    for (const option of options) {
      const last = found.at(-1);
      if (last && last.name === option.group) last.options.push(option);
      else found.push({ name: option.group, options: [option] });
    }
    return found;
  });
</script>

{#snippet items(list: Option[])}
  {#each list as option (option.value)}
    <Select.Item value={option.value} label={option.label} class="min-h-10">
      {#if option.icon}
        <option.icon aria-hidden="true" />
      {/if}
      <div class="min-w-0 truncate">{option.label}</div>
    </Select.Item>
  {/each}
{/snippet}

<Select.Root
  type="single"
  {disabled}
  bind:value={
    () => value,
    (next) => {
      value = next;
      onchange?.(next);
    }
  }
>
  <Select.Trigger
    {id}
    aria-label={label && (current ? `${label}: ${current.label}` : label)}
    class={cn("w-full min-w-0 data-[size=default]:h-10", className)}
    aria-invalid={invalid || undefined}
    aria-describedby={describedby}
  >
    {#if current}
      <span class="flex min-w-0 items-center gap-2">
        {#if current.icon}
          <current.icon aria-hidden="true" />
        {/if}
        <span class="truncate">{current.short ?? current.label}</span>
      </span>
    {:else}
      <span class="text-muted-foreground">{placeholder}</span>
    {/if}
  </Select.Trigger>
  <Select.Content>
    {#each groups as group (group.name ?? "")}
      {#if group.name}
        <Select.Group>
          <Select.GroupHeading>{group.name}</Select.GroupHeading>
          {@render items(group.options)}
        </Select.Group>
      {:else}
        {@render items(group.options)}
      {/if}
    {/each}
  </Select.Content>
</Select.Root>
