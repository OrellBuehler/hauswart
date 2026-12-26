<script lang="ts">
  import { onMount } from "svelte";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import { PASSKEY_NAME_MAX, type Passkey } from "#lib/api/schemas/security.ts";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDate } from "#lib/format.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";
  import {
    createPasskey,
    PasskeyPromptError,
    passkeysAvailable,
  } from "#lib/passkeys.ts";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import OwnPassword from "./own-password.svelte";

  let { username, passkeys }: { username: string; passkeys: Passkey[] } =
    $props();

  let available = $state(true);
  onMount(() => {
    available = passkeysAvailable();
  });

  let addOpen = $state(false);
  let name = $state("");
  let password = $state("");
  let errors = $state<{ name?: string; password?: string }>({});

  let target = $state<Passkey | undefined>();
  let removeOpen = $state(false);

  function askAdd() {
    name = "";
    password = "";
    errors = {};
    addOpen = true;
  }

  async function add(): Promise<string | void> {
    errors = {
      ...(name.trim() === "" ? { name: m.field_required() } : {}),
      ...(password === "" ? { password: m.field_required() } : {}),
    };
    if (errors.name || errors.password) return "";
    try {
      const passkey = await createPasskey(api, name, password);
      password = "";
      toast.success(m.account_passkeys_added({ name: passkey.name }));
      await invalidateAfterOverlay();
    } catch (err) {
      if (err instanceof PasskeyPromptError) {
        return err.exists
          ? m.account_passkeys_exists()
          : m.account_passkeys_failed();
      }
      if (apiFieldErrors(err).currentPassword) {
        errors = { password: m.account_password_current_wrong() };
        return "";
      }
      return apiErrorMessage(err, { conflict: m.account_passkeys_limit() });
    }
  }

  function askRemove(passkey: Passkey) {
    target = passkey;
    removeOpen = true;
  }

  async function remove() {
    if (!target) return;
    const { id, name: removed } = target;
    await api.call(endpoints.passkeysDelete, { params: { id } });
    toast.success(m.account_passkeys_removed({ name: removed }));
    await invalidateAfterOverlay();
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.account_passkeys_title()}</Card.Title>
    <Card.Description>{m.account_passkeys_description()}</Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if passkeys.length === 0}
      <p class="text-muted-foreground text-sm">{m.account_passkeys_empty()}</p>
    {:else}
      <ul class="divide-y rounded-lg border">
        {#each passkeys as passkey (passkey.id)}
          <li
            class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="flex min-w-0 flex-col gap-1">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span class="min-w-0 font-medium wrap-anywhere">
                  {passkey.name}
                </span>
                {#if passkey.backedUp}
                  <Badge variant="secondary">
                    {m.account_passkeys_synced()}
                  </Badge>
                {/if}
              </div>
              <p class="text-muted-foreground text-xs text-pretty">
                {m.account_passkeys_created({
                  date: formatDate(passkey.createdAt),
                })} ·
                {passkey.lastUsedAt
                  ? m.account_passkeys_used({
                      date: formatDate(passkey.lastUsedAt),
                    })
                  : m.account_passkeys_unused()}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="text-destructive hover:text-destructive shrink-0 self-start sm:self-center"
              aria-label={m.account_passkeys_remove_aria({
                name: passkey.name,
              })}
              onclick={() => askRemove(passkey)}
            >
              {m.account_passkeys_remove()}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if available}
      <div>
        <Button
          type="button"
          variant={passkeys.length === 0 ? "default" : "outline"}
          onclick={askAdd}
        >
          <PlusIcon />{m.account_passkeys_add()}
        </Button>
      </div>
    {:else}
      <p class="text-muted-foreground text-sm text-pretty">
        {m.account_passkeys_unavailable()}
      </p>
    {/if}
  </Card.Content>
</Card.Root>

<FormDialog
  bind:open={addOpen}
  title={m.account_passkeys_add()}
  description={m.account_passkeys_add_description()}
  submitLabel={m.account_2fa_next()}
  pendingLabel={m.auth_passkey_pending()}
  onsubmit={add}
>
  <Field
    id="passkey-name"
    label={m.account_passkeys_name()}
    error={errors.name}
  >
    {#snippet children({ describedby, invalid })}
      <Input
        id="passkey-name"
        maxlength={PASSKEY_NAME_MAX}
        placeholder={m.account_passkeys_name_placeholder()}
        autocomplete="off"
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={name}
      />
    {/snippet}
  </Field>
  <OwnPassword
    id="passkey-password"
    {username}
    error={errors.password}
    bind:value={password}
  />
</FormDialog>

<ConfirmDialog
  bind:open={removeOpen}
  title={m.account_passkeys_remove_title()}
  description={m.account_passkeys_remove_description({
    name: target?.name ?? "",
  })}
  confirmLabel={m.account_passkeys_remove()}
  pendingLabel={m.account_passkeys_removing()}
  destructive
  onconfirm={remove}
/>
