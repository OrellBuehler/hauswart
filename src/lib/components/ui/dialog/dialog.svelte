<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import { useOverlayHistory } from "#lib/overlays/use-overlay-history.svelte.ts";

  let {
    open = $bindable(false),
    closeOnBack = true,
    holdBack,
    ...restProps
  }: DialogPrimitive.RootProps & {
    /** The back gesture closes the dialog instead of leaving the page. */
    closeOnBack?: boolean;
    /** Asked when the back gesture is used: true keeps the dialog open (it asks about unsaved input, say). */
    holdBack?: () => boolean;
  } = $props();

  useOverlayHistory({
    open: () => open,
    close: () => (open = false),
    enabled: () => closeOnBack,
    holdBack: () => holdBack?.() ?? false,
  });
</script>

<DialogPrimitive.Root bind:open {...restProps} />
