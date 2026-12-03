<script lang="ts">
  import HandIcon from "@lucide/svelte/icons/hand";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import { onMount, untrack, type Snippet } from "svelte";
  import { api } from "#lib/api/browser.ts";
  import type { VehicleModelPart } from "#lib/api/enums.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type {
    VehicleModel,
    VehicleModelParts,
  } from "#lib/api/schemas/vehicle-models.ts";
  import { formatBytes } from "#lib/attachments/files.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Skeleton } from "#lib/components/ui/skeleton/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { readViewerTheme } from "#lib/garage/viewer-theme.ts";
  import type { CarViewer, ViewerErrorCode } from "#lib/garage/viewer/index.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * The 3D view of a car's model. It loads the viewer (`lib/garage/viewer/`, which pulls in three.js) with a dynamic
   * `import()`, so the library is its own chunk that is fetched only where a model is shown, reads the file through
   * the typed client and keeps the viewer in step with the props. Everything that goes wrong shows the `fallback`
   * (the car's photo) with a sentence and, where trying again can help, a button. It fills its positioned parent.
   */
  let {
    assetId,
    model,
    parts,
    active = null,
    highlight = null,
    name,
    touchToggle = true,
    onpick,
    onready,
    onmanage,
    suspended = false,
    fallback,
    class: className,
  }: {
    assetId: string;
    /** The file to show (a new `sha256` loads again) and what the skeleton says of it. */
    model: Pick<VehicleModel, "filename" | "size" | "sha256">;
    /** Which nodes belong to which part; live edits are shown at once. */
    parts: VehicleModelParts;
    /** The part that moves out and stands out. */
    active?: VehicleModelPart | null;
    /** A node to make stand out without moving it (a hovered row of the list of nodes). */
    highlight?: string | null;
    /** The car's name, for the label of the canvas. */
    name: string;
    /** Offer "free rotation" on a touch screen, where a swipe otherwise scrolls the page. */
    touchToggle?: boolean;
    /** A click or tap on the model: the file name of the node, null on the background. */
    onpick?: (node: string | null) => void;
    /** The model is shown; `nodes` are its named nodes. */
    onready?: (nodes: string[]) => void;
    /**
     * Opens the dialog of the model. Offered next to every problem (the model can be replaced or deleted whatever is
     * wrong with it), so a model that cannot be shown can still be managed.
     */
    onmanage?: () => void;
    /**
     * Gives up the WebGL context while something else shows the model (the dialog's own view): a page keeps one
     * context for the model at a time. The view starts again when this ends.
     */
    suspended?: boolean;
    /** Shown in place of the 3D view when it cannot be shown: the car's photo. */
    fallback?: Snippet;
    class?: string;
  } = $props();

  type State =
    | { kind: "loading" }
    | { kind: "ready" }
    | {
        kind: "problem";
        message: string;
        retry: boolean;
        /** Trying again will not help (the script chunk failed twice): the page has to be loaded again. */
        reload?: boolean;
      };

  let view = $state<State>({ kind: "loading" });
  let attempt = $state(0);
  let viewer = $state.raw<CarViewer | null>(null);
  let canvas = $state<HTMLCanvasElement>();
  let container = $state<HTMLElement>();
  let free = $state(false);
  let coarse = $state(false);

  onMount(() => {
    const query = matchMedia("(pointer: coarse)");
    coarse = query.matches;
    const change = (event: MediaQueryListEvent) => (coarse = event.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  });

  const MESSAGES: Record<ViewerErrorCode, () => string> = {
    no_webgl: () => m.garage_model_no_webgl(),
    parse_failed: () => m.garage_model_parse_failed(),
    no_meshes: () => m.garage_model_empty(),
    too_heavy: () => m.garage_model_too_heavy(),
    degenerate: () => m.garage_model_degenerate(),
    superseded: () => m.garage_model_load_failed(),
  };

  /** three.js is a chunk of its own: it is fetched here, the first time a model is shown. */
  const loadLibrary = () => import("#lib/garage/viewer/index.ts");
  type Library = Awaited<ReturnType<typeof loadLibrary>>;

  // A dynamic import that failed may be remembered as failed by the browser: the second failure is not retried.
  let libraryFailed = false;

  /** Why the model is not shown, in words, and whether trying again can change it. */
  function problemOf(
    err: unknown,
    phase: "library" | "file" | "viewer",
    library: Library | null,
  ): State {
    if (library?.isViewerError(err)) {
      return {
        kind: "problem",
        message: MESSAGES[err.code](),
        // a model that cannot be read or has nothing in it stays that way; WebGL does not come back by asking
        retry: err.code === "superseded",
      };
    }
    if (isApiError(err)) {
      return { kind: "problem", message: apiErrorMessage(err), retry: true };
    }
    console.error(`3D view: ${phase} failed`, err);
    if (phase === "library") {
      const again = libraryFailed;
      libraryFailed = true;
      return {
        kind: "problem",
        message: m.garage_model_load_failed(),
        retry: !again,
        reload: again,
      };
    }
    return {
      kind: "problem",
      message: navigator.onLine
        ? m.garage_model_load_failed()
        : m.garage_model_offline(),
      retry: true,
    };
  }

  // The canvas is made again for every file and every try: a context that was given up cannot be taken again.
  const generation = $derived(`${model.sha256}:${attempt}`);

  // Another file starts again: the problem of the one before says nothing about it, and with no canvas there is
  // nothing else that would load it.
  $effect.pre(() => {
    void model.sha256;
    untrack(() => {
      if (view.kind === "problem") view = { kind: "loading" };
    });
  });

  $effect(() => {
    const element = canvas;
    if (!element) return;
    const id = untrack(() => assetId);
    const request = new AbortController();
    let created: CarViewer | null = null;
    let stopped = false;
    view = { kind: "loading" };

    void (async () => {
      let phase: "library" | "file" | "viewer" = "library";
      let library: Library | null = null;
      try {
        library = await loadLibrary();
        libraryFailed = false;
        // a newer effect (another file, another try, the end of this component) came while the chunk loaded
        if (stopped) return;
        phase = "file";
        const response = await api.call(endpoints.vehicleModelFile, {
          params: { id },
          signal: request.signal,
        });
        if (stopped) return;
        const bytes = await response.arrayBuffer();
        if (stopped) return;
        phase = "viewer";
        const next = library.createCarViewer(
          element,
          untrack(() => ({
            theme: readViewerTheme(element),
            parts,
            touchMode: free ? "free" : "scroll",
          })),
        );
        created = next;
        next.onPick((node) => onpick?.(node));
        next.onContextLost(() => {
          if (stopped) return;
          view = {
            kind: "problem",
            message: m.garage_model_context_lost(),
            retry: true,
          };
        });
        next.onError((error) => {
          if (stopped) return;
          view = problemOf(error, "viewer", library);
        });
        const loaded = await next.load(bytes);
        if (stopped) return;
        viewer = next;
        view = { kind: "ready" };
        onready?.(loaded.nodes);
      } catch (err) {
        if (stopped) return;
        if (library?.isViewerError(err) && err.code === "superseded") return;
        created?.dispose();
        created = null;
        view = problemOf(err, phase, library);
      }
    })();

    return () => {
      stopped = true;
      request.abort();
      created?.dispose();
      if (viewer === created) viewer = null;
    };
  });

  $effect(() => viewer?.setParts(parts));
  $effect(() => viewer?.setActive(active));
  $effect(() => viewer?.highlightNode(highlight));
  $effect(() => viewer?.setTouchMode(free ? "free" : "scroll"));

  // the accent follows the palette: the page's class (dark or not) and the system setting change the tokens
  $effect(() => {
    const current = viewer;
    const element = canvas;
    if (!current || !element) return;
    const apply = () => current.setTheme(readViewerTheme(element));
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    return () => observer.disconnect();
  });

  // free rotation ends with a touch anywhere else on the page
  $effect(() => {
    if (!free) return;
    const away = (event: PointerEvent) => {
      if (container && !container.contains(event.target as Node)) free = false;
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  });

  const showCanvas = $derived(view.kind !== "problem" && !suspended);
</script>

<div bind:this={container} class={cn("absolute inset-0", className)}>
  {#if showCanvas}
    {#key generation}
      <!-- A canvas counts as interactive for the a11y check, but this one is a picture for assistive technology: its label says what it shows. -->
      <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
      <canvas
        bind:this={canvas}
        role="img"
        aria-label={m.garage_model_aria({ name })}
        class={cn(
          "absolute inset-0 size-full transition-opacity duration-300 motion-reduce:transition-none",
          view.kind === "ready" ? "opacity-100" : "opacity-0",
        )}
      ></canvas>
    {/key}
  {/if}

  {#if suspended}
    {@render fallback?.()}
  {:else if view.kind === "loading"}
    <div
      class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6"
      role="status"
    >
      <Skeleton class="absolute inset-0 rounded-none" />
      <LoaderCircleIcon
        class="text-muted-foreground relative size-6 animate-spin"
        aria-hidden="true"
      />
      <p class="text-muted-foreground relative text-center text-sm">
        {m.garage_model_loading({ size: formatBytes(model.size) })}
      </p>
    </div>
  {:else if view.kind === "problem"}
    {@render fallback?.()}
    <div
      role="alert"
      class="bg-background/90 absolute inset-x-2 bottom-2 flex flex-col gap-2 rounded-lg border p-3 text-sm shadow-sm backdrop-blur"
    >
      <div class="flex items-start gap-2">
        <TriangleAlertIcon
          class="text-warning mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <p class="min-w-0 flex-1 wrap-anywhere">{view.message}</p>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        {#if onmanage}
          <Button variant="outline" size="sm" onclick={onmanage}>
            {m.garage_model_manage()}
          </Button>
        {/if}
        {#if view.reload}
          <Button variant="outline" size="sm" onclick={() => location.reload()}>
            {m.garage_model_reload_page()}
          </Button>
        {:else if view.retry}
          <Button
            variant="outline"
            size="sm"
            onclick={() => {
              attempt += 1;
              view = { kind: "loading" };
            }}
          >
            {m.common_retry()}
          </Button>
        {/if}
      </div>
    </div>
  {:else if coarse && touchToggle}
    <Button
      variant="secondary"
      size="sm"
      aria-pressed={free}
      class="absolute start-2 bottom-2 shadow-sm"
      onclick={() => (free = !free)}
    >
      <HandIcon />
      {free ? m.garage_model_touch_done() : m.garage_model_touch_free()}
    </Button>
  {/if}
</div>
