<script lang="ts">
  import { resolve } from "$app/paths";
  import type { FloorPlanRoom } from "#lib/api/schemas/floor-plans.ts";
  import {
    clearAround,
    fitLabel,
    frameAround,
    NEIGHBOUR_CUT_MM,
    sameOpening,
    segmentToPlan,
    segmentToShape,
    snapped,
    spreadPoints,
    type Frame,
    type Segment,
  } from "#lib/floor-plans/drawing.ts";
  import {
    labelPoint,
    onFloor,
    toPlan,
    type Placement,
    type Point,
  } from "#lib/floor-plans/geometry.ts";
  import { areaText, shapeTitle } from "#lib/floor-plans/labels.ts";
  import { cn } from "#lib/utils.ts";
  import FloorPlanShape from "./floor-plan-shape.svelte";

  let {
    shapes,
    variant,
    label,
    frame,
    href,
    arranging = false,
    selected = null,
    placing = false,
    pending = null,
    highlight = null,
    onselect,
    onmove,
    ondrop,
    onnudge,
    onpoint,
    class: className,
  }: {
    shapes: FloorPlanRoom[];
    /** `plan` names the rooms, `room` numbers the devices of one, `preview` is only the picture. */
    variant: "plan" | "room" | "preview";
    /** The accessible name of the picture. */
    label: string;
    /** The part of the plan to show; the shapes with a margin when left out. */
    frame?: Frame | null;
    /** Where a room of the whole plan leads. */
    href?: (shape: FloorPlanRoom) => string;
    /** Rooms are dragged and moved with the arrow keys instead of opened. */
    arranging?: boolean;
    selected?: string | null;
    /** A tap (or the arrow keys and Enter) reports a point of the plan. */
    placing?: boolean;
    /** The point that is being saved. */
    pending?: Point | null;
    highlight?: string | null;
    onselect?: (id: string) => void;
    onmove?: (id: string, placement: Placement) => void;
    ondrop?: (id: string) => void;
    onnudge?: (id: string, placement: Placement) => void;
    onpoint?: (point: Point) => void;
    class?: string;
  } = $props();

  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  let svg = $state<SVGSVGElement>();
  let size = $state.raw({ width: 0, height: 0 });
  let cursor = $state.raw<Point | null>(null);
  let drag: {
    id: string;
    pointer: number;
    start: Point;
    from: Placement;
    moved: boolean;
  } | null = null;

  const box = $derived(frame ?? frameAround(shapes));
  /** Pixels per millimetre; 0 until the picture has been measured. Text and markers keep their pixel size. */
  const scale = $derived(
    size.width ? Math.min(size.width / box.width, size.height / box.height) : 0,
  );
  const wall = $derived(
    scale ? Math.min(Math.max(100, 2 / scale), 7 / scale) : 100,
  );

  const drawn = $derived.by(() => {
    const gaps = shapes.flatMap((shape) =>
      shape.geometry.openings
        .filter((opening) => opening.kind !== "window")
        .map((opening) => ({ shape, at: segmentToPlan(shape, opening) })),
    );
    const swung: Segment[] = [];
    // the smaller room gets the leaf of a door both rooms have, and is painted over the larger one, so that
    // a room dropped onto another can still be seen and dragged away
    const bySize = [...shapes].sort((a, b) => a.areaSqm - b.areaSqm);
    const items = bySize.map((shape) => ({
      shape,
      floor: shape.geometry.floor.map((p) => toPlan(shape, p)),
      dots: shape.assets.map((asset) => ({
        id: asset.assetId,
        ...toPlan(shape, asset),
      })),
      cuts: gaps
        .filter((gap) => gap.shape !== shape)
        .map((gap) => ({
          ...segmentToShape(shape, gap.at),
          near: NEIGHBOUR_CUT_MM,
        })),
      doors: shape.geometry.openings.filter((opening) => {
        if (opening.kind !== "door") return false;
        const at = segmentToPlan(shape, opening);
        if (swung.some((other) => sameOpening(other, at))) return false;
        swung.push(at);
        return true;
      }),
    }));
    return items.reverse();
  });

  const markers = $derived.by(() => {
    if (variant !== "room" || !scale) return [];
    return drawn
      .flatMap(({ shape, floor }) => {
        const spread = spreadPoints(
          shape.assets.map((asset) => toPlan(shape, asset)),
          26 / scale,
          floor,
        );
        return shape.assets.map((asset, index) => ({
          ...asset,
          at: spread[index],
          number: index + 1,
        }));
      })
      .sort(
        (a, b) =>
          Number(a.assetId === highlight) - Number(b.assetId === highlight),
      );
  });

  $effect(() => {
    if (!placing) cursor = null;
  });

  function measure(node: SVGSVGElement) {
    const observer = new ResizeObserver(([entry]) => {
      size = {
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      };
    });
    observer.observe(node);
    return () => observer.disconnect();
  }

  function planPointOf(event: MouseEvent): Point | null {
    const matrix = svg?.getScreenCTM();
    if (!matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix.inverse(),
    );
    return { x: point.x, y: point.y };
  }

  function nameLabel(shape: FloorPlanRoom, floor: Point[]) {
    const at = labelPoint(floor);
    const clear = clearAround(floor, at);
    const fitted = fitLabel(shapeTitle(shape), areaText(shape.areaSqm), {
      width: (clear.width - 2 * wall) * scale - 4,
      height: (clear.height - 2 * wall) * scale - 2,
    });
    return fitted && { at, ...fitted };
  }

  function pointerdown(event: PointerEvent, shape: FloorPlanRoom) {
    if (drag || event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as SVGGElement).focus({ preventScroll: true });
    onselect?.(shape.id);
    const start = planPointOf(event);
    if (!start) return;
    svg?.setPointerCapture(event.pointerId);
    drag = {
      id: shape.id,
      pointer: event.pointerId,
      start,
      from: { x: shape.x, y: shape.y, rotation: shape.rotation },
      moved: false,
    };
  }

  function pointermove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const at = planPointOf(event);
    if (!at) return;
    const dx = at.x - drag.start.x;
    const dy = at.y - drag.start.y;
    // a tap that trembles a little selects, it does not move
    if (!drag.moved && Math.hypot(dx, dy) * scale < 4) return;
    drag.moved = true;
    onmove?.(drag.id, {
      x: snapped(drag.from.x + dx),
      y: snapped(drag.from.y + dy),
      rotation: drag.from.rotation,
    });
  }

  function release(event: PointerEvent, cancelled: boolean) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { id, from, moved } = drag;
    drag = null;
    if (!moved) return;
    if (cancelled) onmove?.(id, from);
    ondrop?.(id);
  }

  function shapeKeydown(event: KeyboardEvent, shape: FloorPlanRoom) {
    const arrow = ARROWS[event.key];
    if (!arrow && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onselect?.(shape.id);
    if (!arrow) return;
    const step = event.shiftKey ? 10 : 100;
    onnudge?.(shape.id, {
      x: snapped(shape.x + arrow[0] * step),
      y: snapped(shape.y + arrow[1] * step),
      rotation: shape.rotation,
    });
  }

  /** A link opens with Enter by itself; the space bar does the same. */
  function linkKeydown(event: KeyboardEvent) {
    if (event.key !== " ") return;
    event.preventDefault();
    event.currentTarget?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  }

  function click(event: MouseEvent) {
    if (!placing) return;
    const at = planPointOf(event);
    if (at) onpoint?.(at);
  }

  function keydown(event: KeyboardEvent) {
    if (!placing || event.target !== event.currentTarget) return;
    const [first] = drawn;
    if (!first) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (cursor) onpoint?.(cursor);
      return;
    }
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.shiftKey ? 500 : 100;
    cursor = cursor
      ? onFloor(first.floor, {
          x: cursor.x + arrow[0] * step,
          y: cursor.y + arrow[1] * step,
        })
      : labelPoint(first.floor);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<svg
  bind:this={svg}
  {@attach measure}
  viewBox="{box.x} {box.y} {box.width} {box.height}"
  role={placing ? "application" : variant === "preview" ? "img" : "group"}
  aria-label={label}
  tabindex={placing ? 0 : undefined}
  class={cn(
    "focus-visible:ring-ring/50 block h-auto w-full rounded-lg outline-none select-none focus-visible:ring-[3px]",
    arranging && "touch-none",
    placing && "cursor-crosshair",
    className,
  )}
  onclick={click}
  onkeydown={keydown}
  onpointermove={pointermove}
  onpointerup={(event) => release(event, false)}
  onpointercancel={(event) => release(event, true)}
>
  {#snippet content(
    item: (typeof drawn)[number],
    floorClass: string,
    wallClass: string,
  )}
    <FloorPlanShape
      shape={item.shape}
      {wall}
      cuts={item.cuts}
      doors={item.doors}
      {floorClass}
      {wallClass}
    />
    {#if scale && variant !== "room"}
      {#each item.dots as dot (dot.id)}
        <circle
          cx={dot.x}
          cy={dot.y}
          r={(variant === "plan" ? 4 : 3.5) / scale}
          class="fill-brand stroke-background"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
      {/each}
    {/if}
    {#if scale && variant === "plan"}
      {@render name(nameLabel(item.shape, item.floor))}
    {/if}
  {/snippet}

  {#snippet name(fitted: ReturnType<typeof nameLabel>)}
    {#if fitted}
      <g
        class="fill-foreground stroke-muted pointer-events-none"
        stroke-width={3 / scale}
        stroke-linejoin="round"
        paint-order="stroke"
        text-anchor="middle"
        dominant-baseline="central"
      >
        <text
          x={fitted.at.x}
          y={fitted.at.y - (fitted.area ? (fitted.size * 0.6) / scale : 0)}
          font-size={fitted.size / scale}
          class="font-medium"
        >
          {fitted.name}
        </text>
        {#if fitted.area}
          <text
            x={fitted.at.x}
            y={fitted.at.y + (fitted.size * 0.65) / scale}
            font-size={(fitted.size - 2) / scale}
            class="fill-muted-foreground tabular-nums"
          >
            {fitted.area}
          </text>
        {/if}
      </g>
    {/if}
  {/snippet}

  {#each drawn as item (item.shape.id)}
    {#if variant !== "plan"}
      <g>{@render content(item, "", "")}</g>
    {:else if arranging}
      <g
        role="button"
        tabindex="0"
        aria-label="{shapeTitle(item.shape)}, {areaText(item.shape.areaSqm)}"
        aria-pressed={selected === item.shape.id}
        class="group cursor-move outline-none"
        onpointerdown={(event) => pointerdown(event, item.shape)}
        onkeydown={(event) => shapeKeydown(event, item.shape)}
      >
        {@render content(
          item,
          cn(
            "group-focus-visible:fill-brand/25",
            selected === item.shape.id && "fill-brand/25",
          ),
          selected === item.shape.id ? "stroke-brand dark:stroke-brand" : "",
        )}
      </g>
    {:else}
      <!-- eslint-disable svelte/no-navigation-without-resolve -- the page hands over the resolved address -->
      <a
        href={href?.(item.shape)}
        aria-label="{shapeTitle(item.shape)}, {areaText(item.shape.areaSqm)}"
        class="group outline-none"
        onkeydown={linkKeydown}
      >
        {@render content(
          item,
          "group-hover:fill-brand/10 group-focus-visible:fill-brand/25",
          "group-focus-visible:stroke-brand dark:group-focus-visible:stroke-brand",
        )}
      </a>
      <!-- eslint-enable svelte/no-navigation-without-resolve -->
    {/if}
  {/each}

  {#each markers as marker (marker.assetId)}
    <a
      href={resolve(`assets/${marker.assetId}`)}
      aria-label="{marker.number}: {marker.name}"
      class={cn("group outline-none", placing && "pointer-events-none")}
      tabindex={placing ? -1 : undefined}
    >
      <title>{marker.name}</title>
      <circle
        cx={marker.at.x}
        cy={marker.at.y}
        r={16 / scale}
        class={cn(
          "group-focus-visible:fill-ring/40 fill-transparent",
          marker.assetId === highlight && "fill-brand/30",
        )}
      />
      <circle
        cx={marker.at.x}
        cy={marker.at.y}
        r={11 / scale}
        class="fill-brand stroke-background"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
      />
      <text
        x={marker.at.x}
        y={marker.at.y}
        font-size={12 / scale}
        text-anchor="middle"
        dominant-baseline="central"
        class="fill-brand-foreground font-semibold tabular-nums"
      >
        {marker.number}
      </text>
    </a>
  {/each}

  {#each [pending, cursor] as point, index (index)}
    {#if point && scale}
      <circle
        cx={point.x}
        cy={point.y}
        r={13 / scale}
        class={cn(
          "fill-brand/25 stroke-brand pointer-events-none",
          index === 0 && "motion-safe:animate-pulse",
        )}
        stroke-width="2"
        stroke-dasharray="4 3"
        vector-effect="non-scaling-stroke"
      />
    {/if}
  {/each}
</svg>
