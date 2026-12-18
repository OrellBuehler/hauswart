<script lang="ts">
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import type { TriggerType } from "#lib/tasks/engine/types.ts";
  import { getLocale } from "#lib/paraglide/runtime.js";
  import { describeTrigger } from "#lib/tasks/describe.ts";
  import Field from "../field.svelte";
  import OptionSelect from "../option-select.svelte";
  import AutoCompleteEditor from "./auto-complete-editor.svelte";
  import CalendarForm from "./calendar-form.svelte";
  import CounterDeltaForm from "./counter-delta-form.svelte";
  import HaCalendarForm from "./ha-calendar-form.svelte";
  import IntervalForm from "./interval-form.svelte";
  import MinPerPeriodForm from "./min-per-period-form.svelte";
  import OneOffForm from "./one-off-form.svelte";
  import StateConditionForm from "./state-condition-form.svelte";
  import {
    ADVANCED_TYPES,
    defaultTrigger,
    EDITABLE_TYPES,
    hasAutoComplete,
    type TriggerDraft,
  } from "./types";
  import WarrantyForm from "./warranty-form.svelte";

  let {
    trigger = $bindable(),
    errors,
    today,
    vehicle,
    part = "essentials",
  }: {
    trigger: TriggerDraft;
    errors: Record<string, string>;
    today: string;
    /**
     * The task form shows the essentials of the rhythm in its own card and the rest of it ("Rhythmus im Detail") under
     * "Weitere Angaben", from the same draft.
     */
    part?: "essentials" | "more";
    /** The vehicle the task belongs to: a counter can read its odometer. */
    vehicle?: { id: string; name: string; unit: string } | undefined;
  } = $props();

  const typeLabels: Record<TriggerType, () => string> = {
    interval: () => m.trigger_type_interval(),
    calendar: () => m.trigger_type_calendar(),
    min_per_period: () => m.trigger_type_min_per_period(),
    one_off: () => m.trigger_type_one_off(),
    warranty: () => m.trigger_type_warranty(),
    counter_delta: () => m.trigger_type_counter_delta(),
    state_condition: () => m.trigger_type_state_condition(),
    ha_calendar: () => m.trigger_type_ha_calendar(),
    kept_bill: () => m.trigger_type_kept_bill(),
  };
  const typeHints: Record<TriggerType, () => string> = {
    interval: () => m.trigger_type_interval_hint(),
    calendar: () => m.trigger_type_calendar_hint(),
    min_per_period: () => m.trigger_type_min_per_period_hint(),
    one_off: () => m.trigger_type_one_off_hint(),
    warranty: () => m.trigger_type_warranty_hint(),
    counter_delta: () => m.trigger_type_counter_delta_hint(),
    state_condition: () => m.trigger_type_state_condition_hint(),
    ha_calendar: () => m.trigger_type_ha_calendar_hint(),
    kept_bill: () => m.trigger_type_kept_bill_hint(),
  };

  const options = $derived(
    EDITABLE_TYPES.map((type) => ({
      value: type,
      label: ADVANCED_TYPES.includes(type)
        ? `${typeLabels[type]()} (${m.trigger_advanced_badge()})`
        : typeLabels[type](),
    })),
  );

  function setType(type: string) {
    if (type === trigger.type) return;
    const next = defaultTrigger(type as TriggerType, today);
    const startDate = "startDate" in trigger ? trigger.startDate : undefined;
    if (startDate && "startDate" in next) next.startDate = startDate;
    trigger = next;
  }
</script>

{#if trigger.type === "kept_bill"}
  {#if part === "essentials"}
    <p class="text-muted-foreground text-sm text-pretty">
      {m.trigger_managed()}
      <strong class="text-foreground font-medium">
        {describeTrigger(trigger, getLocale())}
      </strong>
    </p>
  {/if}
{:else}
  <div class="flex flex-col gap-5">
    {#if part === "essentials"}
      <Field
        id="trigger-type"
        label={m.trigger_form_type()}
        hint={trigger.type === "interval"
          ? undefined
          : typeHints[trigger.type]()}
      >
        {#snippet children({ describedby })}
          <div class="flex items-center gap-2">
            <OptionSelect
              id="trigger-type"
              value={trigger.type}
              {options}
              {describedby}
              onchange={setType}
            />
            {#if ADVANCED_TYPES.includes(trigger.type)}
              <Badge variant="secondary" class="shrink-0 max-sm:hidden">
                {m.trigger_advanced_badge()}
              </Badge>
            {/if}
          </div>
        {/snippet}
      </Field>
    {/if}

    {#if trigger.type === "interval"}
      <IntervalForm bind:trigger {errors} {part} />
    {:else if trigger.type === "calendar"}
      <CalendarForm bind:trigger {errors} {part} />
    {:else if trigger.type === "min_per_period"}
      {#if part === "essentials"}
        <MinPerPeriodForm bind:trigger {errors} />
      {/if}
    {:else if trigger.type === "one_off"}
      {#if part === "essentials"}
        <OneOffForm bind:trigger {errors} />
      {/if}
    {:else if trigger.type === "warranty"}
      <WarrantyForm bind:trigger {errors} {part} />
    {:else if trigger.type === "counter_delta"}
      <CounterDeltaForm bind:trigger {errors} {vehicle} {part} />
    {:else if trigger.type === "state_condition"}
      <StateConditionForm bind:trigger {errors} {part} />
    {:else if trigger.type === "ha_calendar"}
      <HaCalendarForm bind:trigger {errors} {part} />
    {/if}
    {#if part === "more" && hasAutoComplete(trigger)}
      <AutoCompleteEditor bind:trigger {errors} />
    {/if}
    {#if part === "essentials" && errors[""]}
      <p class="text-destructive text-xs text-pretty">{errors[""]}</p>
    {/if}
  </div>
{/if}
