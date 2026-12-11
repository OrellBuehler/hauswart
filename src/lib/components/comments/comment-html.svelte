<script lang="ts">
  import { cn } from "#lib/utils.ts";

  let { html, class: className }: { html: string; class?: string } = $props();
</script>

<div class={cn("prose-hw prose-hw-compact", className)}>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- server-sanitized comment rendering (`comment` profile in server/docs/markdown.ts) -->
  {@html html}
</div>
