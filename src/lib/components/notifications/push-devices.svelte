<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import BellOffIcon from "@lucide/svelte/icons/bell-off";
  import BellRingIcon from "@lucide/svelte/icons/bell-ring";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import SmartphoneIcon from "@lucide/svelte/icons/smartphone";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { PushDevice } from "#lib/api/schemas/push.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDate, formatRelativeInstant } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import {
    currentSupport,
    removePushDevice,
    switchPushOn,
    thisDeviceId,
  } from "#lib/push/browser.ts";
  import type { PushSupport } from "#lib/push/plan.ts";

  let {
    userId,
    publicKey,
    devices,
  }: { userId: string; publicKey: string; devices: PushDevice[] } = $props();

  let support = $state<PushSupport | undefined>();
  let here = $state<string | null>(null);
  let switching = $state(false);
  /** The device a request runs for. */
  let busy = $state<string | undefined>();
  let error = $state<string | undefined>();

  const isOn = $derived(devices.some((device) => device.id === here));

  function look() {
    support = currentSupport();
    here = thisDeviceId(userId);
  }

  $effect(look);

  const NOTES: Record<
    Exclude<PushSupport, "ready">,
    { title: () => string; body: () => string }
  > = {
    install: {
      title: () => m.push_install_title(),
      body: () => m.push_install_body(),
    },
    denied: {
      title: () => m.push_denied_title(),
      body: () => m.push_denied_body(),
    },
    unsupported: {
      title: () => m.push_unsupported_title(),
      body: () => m.push_unsupported_body(),
    },
  };

  async function switchOn() {
    switching = true;
    error = undefined;
    try {
      if (await switchPushOn(userId, publicKey)) {
        toast.success(m.push_on_toast());
        await refreshAll();
      } else {
        error = m.push_refused();
      }
    } catch (err) {
      console.error("switching push on failed", err);
      error = apiErrorMessage(err, { internal: m.push_failed() });
    } finally {
      look();
      switching = false;
    }
  }

  async function run(device: PushDevice, action: () => Promise<void>) {
    busy = device.id;
    error = undefined;
    try {
      await action();
      await refreshAll();
    } catch (err) {
      error = apiErrorMessage(err);
    } finally {
      look();
      busy = undefined;
    }
  }

  const test = (device: PushDevice) =>
    run(device, async () => {
      const result = await api.call(endpoints.pushDevicesTest, {
        params: { id: device.id },
      });
      if (result.status === "sent") toast.success(m.push_test_sent());
      else if (result.status === "gone") error = m.push_test_gone();
      else error = m.push_test_failed({ code: result.error ?? "" });
    });

  const remove = (device: PushDevice) =>
    run(device, async () => {
      await removePushDevice(userId, device.id);
      toast.success(m.push_device_removed({ name: device.label }));
    });
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.push_title()}</Card.Title>
    <Card.Description class="text-pretty">
      {m.push_description()}
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <FormAlert message={error} />

    {#if support && support !== "ready"}
      <Alert.Root>
        <BellOffIcon />
        <Alert.Title>{NOTES[support].title()}</Alert.Title>
        <Alert.Description class="text-pretty">
          {NOTES[support].body()}
        </Alert.Description>
      </Alert.Root>
    {:else if !isOn}
      <Button
        type="button"
        size="lg"
        class="self-start"
        disabled={!support || switching}
        onclick={switchOn}
      >
        {#if switching}
          <LoaderCircleIcon class="animate-spin" />{m.push_on_pending()}
        {:else}
          <BellRingIcon />{m.push_on()}
        {/if}
      </Button>
    {/if}

    <section class="flex flex-col gap-3" aria-labelledby="push-devices">
      <h3 id="push-devices" class="text-sm font-medium">
        {m.push_devices_title()}
      </h3>
      {#if devices.length === 0}
        <p
          class="text-muted-foreground rounded-lg border border-dashed px-3 py-6 text-center text-sm"
        >
          {m.push_devices_empty()}
        </p>
      {:else}
        <ul class="divide-y rounded-lg border">
          {#each devices as device (device.id)}
            <li
              class="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div class="flex min-w-0 items-center gap-3">
                <span
                  class="bg-muted text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md"
                  aria-hidden="true"
                >
                  <SmartphoneIcon class="size-4" />
                </span>
                <div class="flex min-w-0 flex-col gap-0.5">
                  <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span class="min-w-0 text-sm font-medium break-words">
                      {device.label}
                    </span>
                    {#if device.id === here}
                      <Badge variant="secondary">{m.push_device_here()}</Badge>
                    {/if}
                  </span>
                  <span class="text-muted-foreground text-xs text-pretty">
                    {m.push_device_added({
                      date: formatDate(device.createdAt),
                    })} ·
                    {device.lastSentAt
                      ? m.push_device_last({
                          when: formatRelativeInstant(device.lastSentAt),
                        })
                      : m.push_device_none()}
                  </span>
                </div>
              </div>
              <div class="flex shrink-0 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy !== undefined}
                  aria-label={m.push_device_test_aria({ name: device.label })}
                  onclick={() => test(device)}
                >
                  {#if busy === device.id}
                    <LoaderCircleIcon class="animate-spin" />
                  {/if}
                  {m.push_device_test()}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy !== undefined}
                  aria-label={m.push_device_remove_aria({ name: device.label })}
                  onclick={() => remove(device)}
                >
                  {m.push_device_remove()}
                </Button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </Card.Content>
</Card.Root>
