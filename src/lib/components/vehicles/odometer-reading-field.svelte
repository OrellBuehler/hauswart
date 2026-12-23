<script lang="ts">
  import Field from "#lib/components/tasks/field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { formatOdometer } from "#lib/vehicles/format.ts";
  import type { VehicleReadingState } from "#lib/vehicles/odometer-state.svelte.ts";
  import { readingText } from "#lib/vehicles/odometer-input.ts";
  import { cn } from "#lib/utils.ts";

  let {
    id,
    value = $bindable(""),
    vehicle,
    label,
    error,
    optional = true,
    onkeydown,
    enterkeyhint,
    prefill = true,
    hint,
    disabled = false,
    inputClass,
  }: {
    id: string;
    value?: string;
    vehicle: VehicleReadingState;
    label?: string;
    error?: string | undefined;
    optional?: boolean;
    onkeydown?: (event: KeyboardEvent) => void;
    enterkeyhint?: "next" | "done" | "go";
    /**
     * Start with the newest reading in the field. A fuel receipt turns it off: its reading is required, and an old number
     * left in the field would be sent as today's.
     */
    prefill?: boolean;
    /** Instead of what the field says about the newest reading. */
    hint?: string | undefined;
    disabled?: boolean;
    inputClass?: string;
  } = $props();

  let touched = $state(false);

  $effect(() => {
    if (prefill && vehicle.phase === "ready" && !touched && value === "") {
      value = readingText(vehicle.latest?.value);
    }
  });

  const unit = $derived(vehicle.phase === "ready" ? vehicle.unit : "km");
  const known = $derived.by(() => {
    if (vehicle.phase === "loading") return m.common_loading();
    if (vehicle.phase === "error") return vehicle.message;
    if (!vehicle.latest) return m.vehicle_odometer_none_hint();
    const reading = {
      value: formatOdometer(vehicle.latest.value, vehicle.unit),
      date: formatDay(vehicle.latest.date),
    };
    return prefill
      ? m.vehicle_odometer_prefilled(reading)
      : m.vehicle_odometer_latest(reading);
  });
</script>

<Field
  {id}
  label={label ?? m.vehicle_odometer_value({ unit })}
  {optional}
  hint={hint ?? known}
  {error}
>
  {#snippet children({ describedby, invalid })}
    <Input
      {id}
      type="text"
      inputmode="decimal"
      autocomplete="off"
      {enterkeyhint}
      {disabled}
      class={cn("h-10 tabular-nums", inputClass)}
      aria-invalid={invalid || undefined}
      aria-describedby={describedby}
      {onkeydown}
      oninput={() => (touched = true)}
      bind:value
    />
  {/snippet}
</Field>
