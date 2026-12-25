<script lang="ts">
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import type { VehicleFuelType } from "#lib/api/enums.ts";
  import { garageHref } from "#lib/garage/links.ts";
  import {
    GARAGE_PARTS,
    partIcon,
    partLabel,
    type GaragePart,
  } from "#lib/garage/parts.ts";
  import type { PartStatus, StatusTone } from "#lib/garage/status.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * The parts of a car as rows with an icon, a name and one status line. A row is a link to
   * `?part=`, so the choice is in the address (reload, share, back gesture). `hovered` follows the row
   * under the pointer or with focus, for whatever shows the car. A phone leaves the overview out: the menu is on
   * the overview there, and a chosen part is a page of its own.
   */
  let {
    assetId,
    active,
    fuelType,
    statuses,
    hovered = $bindable(null),
    class: className,
  }: {
    assetId: string;
    active: GaragePart;
    /** Decides whether the energy part is a tank or a battery. */
    fuelType: VehicleFuelType | null;
    statuses: Record<GaragePart, PartStatus>;
    hovered?: GaragePart | null;
    class?: string;
  } = $props();

  const tones: Record<StatusTone, string> = {
    default: "text-muted-foreground",
    warning: "text-warning",
    danger: "text-destructive",
  };
</script>

<nav aria-label={m.garage_parts_aria()} class={className}>
  <ul class="flex flex-col gap-2">
    {#each GARAGE_PARTS as part (part)}
      {@const Icon = partIcon(part, fuelType)}
      {@const status = statuses[part]}
      {@const current = part === active}
      <li class={cn(part === "overview" && "max-md:hidden")}>
        <a
          href={garageHref(assetId, part)}
          aria-current={current ? "page" : undefined}
          data-sveltekit-reset="false"
          class={cn(
            "focus-visible:ring-ring/50 flex min-h-14 items-center gap-3 rounded-xl border px-3 py-2 transition-colors outline-none focus-visible:ring-[3px]",
            current
              ? "border-brand/60 bg-brand/10"
              : "bg-card hover:bg-accent/50",
          )}
          onpointerenter={() => (hovered = part)}
          onpointerleave={() => (hovered = null)}
          onfocus={() => (hovered = part)}
          onblur={() => (hovered = null)}
        >
          <span
            class={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg",
              current
                ? "bg-brand text-brand-foreground"
                : "bg-muted text-muted-foreground",
            )}
            aria-hidden="true"
          >
            <Icon class="size-5" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium wrap-anywhere">
              {partLabel(part, fuelType)}
            </span>
            <span
              class={cn(
                "line-clamp-2 text-xs wrap-anywhere",
                tones[status.tone],
              )}
            >
              {status.text}
            </span>
          </span>
          <ChevronRightIcon
            class="text-muted-foreground size-4 shrink-0"
            aria-hidden="true"
          />
        </a>
      </li>
    {/each}
  </ul>
</nav>
