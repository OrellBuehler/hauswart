<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { tick, untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { page } from "$app/state";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import { SIGN_IN_CODE_LIFETIME_MS } from "#lib/api/schemas/auth.ts";
  import { appSignInLink } from "#lib/auth/app-sign-in.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import QrCode from "#lib/components/assets/qr-code.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    open = $bindable(false),
    userName,
  }: { open?: boolean; userName: string } = $props();

  const CHECK_EVERY_MS = 3000;

  let link = $state<string | undefined>();
  let endsAt = $state(0);
  let now = $state(Date.now());
  let error = $state<string | undefined>();
  let known: Set<string> | undefined;
  /** Counts the codes asked for, so that an answer for an earlier one is dropped. */
  let round = 0;

  const left = $derived(Math.max(0, Math.ceil((endsAt - now) / 1000)));
  const time = $derived(
    `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`,
  );

  async function mobileDevices() {
    const { items } = await api.call(endpoints.tokensList);
    return items.filter((token) => token.kind === "mobile");
  }

  async function show() {
    const mine = (round += 1);
    link = undefined;
    error = undefined;
    try {
      const devices = await mobileDevices();
      const { code } = await api.call(endpoints.authSignInCode);
      if (mine !== round) return;
      known = new Set(devices.map((device) => device.id));
      now = Date.now();
      endsAt = now + SIGN_IN_CODE_LIFETIME_MS;
      link = appSignInLink(page.url.origin, code);
    } catch (err) {
      if (mine === round) error = apiErrorMessage(err);
    }
  }

  async function check() {
    const mine = round;
    try {
      const added = (await mobileDevices()).find(
        (device) => !known?.has(device.id),
      );
      if (mine !== round) return;
      error = undefined;
      if (!added) return;
      open = false;
      toast.success(m.devices_add_done({ name: added.name }));
      // The dialog gives up its history entry in an effect; the refresh has to wait for that.
      await tick();
      await invalidateAfterOverlay();
    } catch (err) {
      if (mine === round) error = apiErrorMessage(err);
    }
  }

  $effect(() => {
    if (!open) return;
    untrack(() => void show());
    return () => {
      round += 1;
      link = undefined;
    };
  });

  $effect(() => {
    if (!link) return;
    const clock = setInterval(() => (now = Date.now()), 1000);
    const watch = setInterval(() => {
      if (untrack(() => left) > 0) void check();
    }, CHECK_EVERY_MS);
    return () => {
      clearInterval(clock);
      clearInterval(watch);
    };
  });
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
    <Dialog.Header>
      <Dialog.Title>{m.devices_add()}</Dialog.Title>
      <Dialog.Description>{m.devices_add_description()}</Dialog.Description>
    </Dialog.Header>
    <FormAlert message={error} />
    {#if link && left > 0}
      <div class="flex flex-col items-center gap-3">
        <div class="w-full max-w-56 rounded-xl border bg-white p-1">
          <QrCode
            value={link}
            label={m.devices_add_qr_label({ server: page.url.origin })}
          />
        </div>
        <p class="text-center text-sm font-medium wrap-anywhere">
          {page.url.origin}
        </p>
        <p class="text-muted-foreground text-center text-sm text-pretty">
          {m.devices_add_valid({ time })}
          {m.devices_add_warning({ name: userName })}
        </p>
      </div>
    {:else if link || error}
      <div class="flex flex-col items-center gap-3">
        {#if link}
          <p class="text-muted-foreground text-sm" role="status">
            {m.devices_add_expired()}
          </p>
        {/if}
        <Button type="button" onclick={show}>{m.devices_add_renew()}</Button>
      </div>
    {:else}
      <p
        class="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm"
        role="status"
      >
        <LoaderCircleIcon class="size-4 animate-spin" />
        {m.devices_add_loading()}
      </p>
    {/if}
    <Dialog.Footer>
      <Button type="button" variant="outline" onclick={() => (open = false)}>
        {m.common_close()}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
