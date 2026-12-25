<script lang="ts">
  import type { FloorPlanRoom } from "#lib/api/schemas/floor-plans.ts";
  import {
    doorSwing,
    wallPieces,
    windowLines,
    type Cut,
    type Segment,
  } from "#lib/floor-plans/drawing.ts";
  import { objectKindLabels } from "#lib/floor-plans/labels.ts";
  import { cn } from "#lib/utils.ts";

  let {
    shape,
    wall,
    cuts = [],
    doors,
    floorClass,
    wallClass,
  }: {
    /** The room in its own system; the drawing turns and moves it into place. */
    shape: Pick<FloorPlanRoom, "x" | "y" | "rotation" | "geometry">;
    /** Thickness of the walls in millimetres. */
    wall: number;
    /** Gaps besides the room's own openings, in its system: doors of the rooms around it. */
    cuts?: readonly Cut[];
    /** The doors drawn with their leaf. */
    doors: readonly Segment[];
    floorClass?: string;
    wallClass?: string;
  } = $props();

  const geometry = $derived(shape.geometry);
  const pieces = $derived(
    wallPieces(geometry.walls, [...geometry.openings, ...cuts], wall / 2),
  );
  const windows = $derived(
    geometry.openings
      .filter((opening) => opening.kind === "window")
      .flatMap((opening) => windowLines(opening, wall / 3)),
  );
  const swings = $derived(
    doors.flatMap((door) => doorSwing(door, geometry.floor) ?? []),
  );
</script>

<g transform="translate({shape.x} {shape.y}) rotate({shape.rotation})">
  <polygon
    points={geometry.floor.map((p) => `${p.x},${p.y}`).join(" ")}
    class={cn("fill-muted stroke-border", floorClass)}
    vector-effect="non-scaling-stroke"
  />
  {#each geometry.objects as object, index (index)}
    <rect
      x={-object.width / 2}
      y={-object.depth / 2}
      width={object.width}
      height={object.depth}
      rx="40"
      transform="translate({object.x} {object.y}) rotate({object.rotation})"
      class="fill-background/50 stroke-muted-foreground/60"
      vector-effect="non-scaling-stroke"
    >
      <title>{objectKindLabels[object.kind]()}</title>
    </rect>
  {/each}
  {#each pieces as piece, index (index)}
    <line
      x1={piece.x1}
      y1={piece.y1}
      x2={piece.x2}
      y2={piece.y2}
      class={cn("stroke-foreground dark:stroke-muted-foreground", wallClass)}
      stroke-width={wall}
      stroke-linecap="round"
    />
  {/each}
  {#each windows as line, index (index)}
    <line
      x1={line.x1}
      y1={line.y1}
      x2={line.x2}
      y2={line.y2}
      class="stroke-foreground dark:stroke-muted-foreground"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
    />
  {/each}
  {#each swings as swing, index (index)}
    <path
      d={swing.arc}
      class="stroke-muted-foreground fill-none"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
    />
    <line
      x1={swing.leaf.x1}
      y1={swing.leaf.y1}
      x2={swing.leaf.x2}
      y2={swing.leaf.y2}
      class="stroke-foreground dark:stroke-muted-foreground"
      stroke-width="1.5"
      vector-effect="non-scaling-stroke"
    />
  {/each}
</g>
