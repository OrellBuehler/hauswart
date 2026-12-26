<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";

  let { variant = "outline" }: { variant?: "outline" | "link" } = $props();

  let retrying = $state(false);

  async function retry() {
    retrying = true;
    try {
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      retrying = false;
    }
  }
</script>

<Button
  {variant}
  size="sm"
  class={variant === "link" ? "h-auto p-0" : ""}
  disabled={retrying}
  onclick={retry}
>
  {#if retrying}
    <LoaderCircleIcon class="animate-spin" />
  {/if}
  {m.common_retry()}
</Button>
