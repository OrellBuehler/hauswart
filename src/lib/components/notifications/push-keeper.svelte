<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { m } from "#lib/paraglide/messages.js";
  import { keepPush } from "#lib/push/browser.ts";

  let { userId }: { userId: string } = $props();

  $effect(() => {
    keepPush(userId)
      .then((state) => {
        if (state !== "lost") return;
        toast.info(m.push_lost(), {
          action: {
            label: m.push_lost_action(),
            onClick: () => void goto(resolve("settings/notifications")),
          },
        });
      })
      .catch((err) => console.warn("renewing push failed", err));
  });
</script>
