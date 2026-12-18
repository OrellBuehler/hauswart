<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { tick, type Snippet } from "svelte";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import { closeRequest } from "./form-close.ts";

  let {
    open = $bindable(false),
    title,
    description,
    submitLabel,
    pendingLabel,
    onsubmit,
    children,
    class: className,
    closeOnBack,
    dirty = false,
  }: {
    open?: boolean;
    title: string;
    description?: string;
    submitLabel: string;
    pendingLabel?: string;
    /** Runs the action. A returned string (or a thrown API error) is shown in the dialog, which stays open. */
    onsubmit: () => Promise<string | void>;
    children: Snippet;
    class?: string;
    /** The back gesture closes the dialog (default, but not while the action runs); `false` leaves it to the page. */
    closeOnBack?: boolean;
    /**
     * True while the form holds input that is not saved. Closing it by Escape, a click outside, the back gesture or Cancel
     * then asks first (`form_discard_title`); a successful action closes it without asking.
     */
    dirty?: boolean;
  } = $props();

  let pending = $state(false);
  let error = $state<string | undefined>();
  let asking = $state(false);
  let keepButton = $state<HTMLButtonElement | null>(null);
  let cancelButton = $state<HTMLButtonElement | null>(null);
  let focusBefore: Element | null = null;

  $effect(() => {
    if (open) error = undefined;
    asking = false;
  });

  $effect(() => {
    if (asking) keepButton?.focus();
  });

  /** A way to close the dialog other than the action: asks first, or leaves the question again. */
  function requestClose(): void {
    const action = closeRequest({ pending, dirty, asking });
    if (action === "close") open = false;
    else if (action === "keep") void keepEditing();
    else if (action === "ask") {
      focusBefore = document.activeElement;
      asking = true;
    }
  }

  async function keepEditing() {
    asking = false;
    await tick();
    const back = focusBefore instanceof HTMLElement && focusBefore.isConnected;
    (back ? (focusBefore as HTMLElement) : cancelButton)?.focus();
  }

  function discard() {
    asking = false;
    open = false;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    asking = false;
    pending = true;
    error = undefined;
    try {
      const problem = await onsubmit();
      if (typeof problem === "string") error = problem;
      else open = false;
    } catch (err) {
      error = apiErrorMessage(err);
    } finally {
      pending = false;
    }
  }
</script>

<Dialog.Root
  bind:open={
    () => open,
    (value) => {
      if (value) open = true;
      else requestClose();
    }
  }
  closeOnBack={(closeOnBack ?? true) && !pending}
  holdBack={() => {
    if (closeRequest({ pending, dirty, asking }) === "close") return false;
    requestClose();
    return true;
  }}
>
  <Dialog.Content
    class={cn("flex flex-col gap-0 overflow-hidden p-0", className)}
  >
    <Dialog.Header class="border-b p-4 pe-12 sm:px-6 sm:py-5 sm:pe-12">
      <Dialog.Title>{title}</Dialog.Title>
      {#if description}
        <Dialog.Description>{description}</Dialog.Description>
      {:else}
        <Dialog.Description class="sr-only">{title}</Dialog.Description>
      {/if}
    </Dialog.Header>
    <form
      class="flex min-h-0 min-w-0 flex-1 flex-col"
      novalidate
      onsubmit={submit}
    >
      <div
        class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-5 overflow-y-auto overscroll-contain p-4 sm:px-6 sm:py-5"
      >
        {@render children()}
      </div>
      <div
        class="bg-background flex flex-col gap-3 border-t px-4 py-3 sm:px-6 sm:py-4"
      >
        {#if asking}
          <p role="alert" class="text-sm font-medium">
            {m.form_discard_title()}
          </p>
          <Dialog.Footer
            class="flex-row flex-wrap-reverse gap-2 max-sm:*:flex-1"
          >
            <Button
              bind:ref={keepButton}
              type="button"
              variant="outline"
              size="lg"
              onclick={keepEditing}
            >
              {m.form_discard_keep()}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="lg"
              onclick={discard}
            >
              {m.form_discard_confirm()}
            </Button>
          </Dialog.Footer>
        {:else}
          <FormAlert message={error} />
          <Dialog.Footer
            class="flex-row flex-wrap-reverse gap-2 max-sm:*:flex-1"
          >
            <Button
              bind:ref={cancelButton}
              type="button"
              variant="outline"
              size="lg"
              disabled={pending}
              onclick={requestClose}
            >
              {m.common_cancel()}
            </Button>
            <Button type="submit" size="lg" disabled={pending}>
              {#if pending}
                <LoaderCircleIcon class="animate-spin" />{pendingLabel ??
                  m.common_saving()}
              {:else}
                {submitLabel}
              {/if}
            </Button>
          </Dialog.Footer>
        {/if}
      </div>
    </form>
  </Dialog.Content>
</Dialog.Root>
