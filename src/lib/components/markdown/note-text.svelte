<script lang="ts">
  import { cn } from "#lib/utils.ts";

  let {
    html,
    text,
    muted = false,
    class: className,
  }: {
    html?: string | null;
    text?: string | null;
    muted?: boolean;
    class?: string;
  } = $props();
</script>

{#if html}
  <div
    class={cn(
      "prose-hw prose-hw-compact",
      muted && "prose-hw-muted",
      className,
    )}
  >
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- server-sanitized rendering (`comment` profile in server/docs/markdown.ts) -->
    {@html html}
  </div>
{:else if text}
  <p
    class={cn(
      "text-sm wrap-anywhere whitespace-pre-line",
      muted && "text-muted-foreground",
      className,
    )}
  >
    {text}
  </p>
{/if}
