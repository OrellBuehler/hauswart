<script lang="ts">
  import { tick } from "svelte";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import SmartphoneIcon from "@lucide/svelte/icons/smartphone";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Security } from "#lib/api/schemas/security.ts";
  import CopyButton from "#lib/components/app/copy-button.svelte";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import QrCode from "#lib/components/assets/qr-code.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDate } from "#lib/format.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import OwnPassword from "./own-password.svelte";

  type Action = "setup" | "renew" | "disable";

  let {
    username,
    twoFactor,
  }: { username: string; twoFactor: Security["twoFactor"] } = $props();

  let action = $state<Action>("setup");
  let passwordOpen = $state(false);
  let password = $state("");
  let passwordError = $state<string | undefined>();

  let app = $state<{ secret: string; uri: string } | undefined>();
  let appOpen = $state(false);
  let code = $state("");
  let codeError = $state<string | undefined>();

  let codes = $state<string[]>([]);
  let codesOpen = $state(false);

  const texts = $derived(
    {
      setup: {
        title: m.account_2fa_title(),
        description: m.account_2fa_description(),
        submit: m.account_2fa_next(),
      },
      renew: {
        title: m.account_recovery_renew(),
        description: m.account_recovery_renew_description(),
        submit: m.account_recovery_create(),
      },
      disable: {
        title: m.account_2fa_disable_title(),
        description: m.account_2fa_disable_description(),
        submit: m.account_2fa_disable(),
      },
    }[action],
  );
  const codesText = $derived(codes.join("\n"));

  function ask(next: Action) {
    action = next;
    password = "";
    passwordError = undefined;
    passwordOpen = true;
  }

  function showCodes(fresh: string[]) {
    codes = fresh;
    codesOpen = true;
  }

  async function run(): Promise<void> {
    const body = { currentPassword: password };
    if (action === "setup") {
      app = await api.call(endpoints.twoFactorSetup, { body });
      code = "";
      codeError = undefined;
      appOpen = true;
    } else if (action === "renew") {
      const fresh = await api.call(endpoints.twoFactorRecoveryCodes, { body });
      showCodes(fresh.recoveryCodes);
    } else {
      await api.call(endpoints.twoFactorDisable, { body });
      toast.success(m.account_2fa_disabled());
      await invalidateAfterOverlay();
    }
  }

  async function confirm(): Promise<string | void> {
    passwordError = undefined;
    if (password === "") {
      passwordError = m.field_required();
      return "";
    }
    try {
      await run();
      password = "";
    } catch (err) {
      if (apiFieldErrors(err).currentPassword) {
        passwordError = m.account_password_current_wrong();
        return "";
      }
      return apiErrorMessage(err, { conflict: m.account_2fa_changed() });
    }
  }

  async function enable(): Promise<string | void> {
    codeError = undefined;
    if (code.trim() === "") {
      codeError = m.field_required();
      return "";
    }
    try {
      const { recoveryCodes } = await api.call(endpoints.twoFactorEnable, {
        body: { code },
      });
      app = undefined;
      toast.success(m.account_2fa_enabled());
      showCodes(recoveryCodes);
    } catch (err) {
      if (apiFieldErrors(err).code) {
        codeError = m.account_2fa_code_wrong();
        return "";
      }
      return apiErrorMessage(err, { conflict: m.account_2fa_changed() });
    }
  }

  async function closeCodes() {
    codesOpen = false;
    await tick();
    await invalidateAfterOverlay();
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title class="flex flex-wrap items-center gap-2">
      {m.account_2fa_title()}
      <Badge variant={twoFactor.enabled ? "default" : "secondary"}>
        {twoFactor.enabled ? m.account_2fa_on() : m.account_2fa_off()}
      </Badge>
    </Card.Title>
    <Card.Description>{m.account_2fa_description()}</Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if twoFactor.enabled}
      <p class="text-sm">
        {#if twoFactor.enabledAt}
          {m.account_2fa_since({ date: formatDate(twoFactor.enabledAt) })} ·
        {/if}
        <span class={{ "text-destructive": twoFactor.recoveryCodesLeft < 3 }}>
          {twoFactor.recoveryCodesLeft === 0
            ? m.account_recovery_none_left()
            : m.account_recovery_left({ count: twoFactor.recoveryCodesLeft })}
        </span>
      </p>
      <div class="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onclick={() => ask("renew")}>
          {m.account_recovery_renew()}
        </Button>
        <Button
          type="button"
          variant="outline"
          class="text-destructive hover:text-destructive"
          onclick={() => ask("disable")}
        >
          {m.account_2fa_disable()}
        </Button>
      </div>
    {:else}
      <div>
        <Button type="button" onclick={() => ask("setup")}>
          <SmartphoneIcon />{m.account_2fa_setup()}
        </Button>
      </div>
    {/if}
  </Card.Content>
</Card.Root>

<FormDialog
  bind:open={passwordOpen}
  title={texts.title}
  description={texts.description}
  submitLabel={texts.submit}
  pendingLabel={m.account_2fa_checking()}
  onsubmit={confirm}
>
  <OwnPassword
    id="two-factor-password"
    {username}
    error={passwordError}
    bind:value={password}
  />
</FormDialog>

<FormDialog
  bind:open={appOpen}
  title={m.account_2fa_app_title()}
  description={m.account_2fa_app_description()}
  submitLabel={m.account_2fa_enable()}
  pendingLabel={m.account_2fa_checking()}
  onsubmit={enable}
>
  {#if app}
    <QrCode
      value={app.uri}
      label={m.account_2fa_qr_label()}
      class="max-w-52 justify-self-center"
    />
    <Button
      href={app.uri}
      variant="outline"
      class="justify-self-center pointer-fine:hidden"
    >
      <SmartphoneIcon />{m.account_2fa_open_app()}
    </Button>
    <div class="flex min-w-0 flex-col gap-2">
      <p class="text-sm font-medium">{m.account_2fa_secret()}</p>
      <div class="flex items-stretch gap-2">
        <code
          class="bg-muted min-w-0 flex-1 rounded-md px-3 py-2 font-mono text-xs"
        >
          {app.secret.replace(/(.{4})(?=.)/g, "$1 ")}
        </code>
        <CopyButton value={app.secret} iconOnly />
      </div>
    </div>
    <Field id="two-factor-code" label={m.account_2fa_code()} error={codeError}>
      {#snippet children({ describedby, invalid })}
        <Input
          id="two-factor-code"
          name="code"
          class="font-mono"
          inputmode="numeric"
          autocomplete="one-time-code"
          enterkeyhint="go"
          maxlength={16}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={code}
        />
      {/snippet}
    </Field>
  {/if}
</FormDialog>

<Dialog.Root
  bind:open={
    () => codesOpen,
    (open) => {
      if (!open) void closeCodes();
    }
  }
>
  <Dialog.Content
    showCloseButton={false}
    interactOutsideBehavior="ignore"
    escapeKeydownBehavior="ignore"
  >
    <Dialog.Header>
      <Dialog.Title>{m.account_recovery_title()}</Dialog.Title>
      <Dialog.Description>
        {m.account_recovery_description()}
      </Dialog.Description>
    </Dialog.Header>
    <Alert.Root class="border-warning/50">
      <TriangleAlertIcon class="text-warning" />
      <Alert.Description>{m.account_recovery_warning()}</Alert.Description>
    </Alert.Root>
    <ul
      class="bg-muted grid grid-cols-1 gap-x-4 gap-y-1 rounded-md px-3 py-2 font-mono text-sm min-[24rem]:grid-cols-2"
    >
      {#each codes as value (value)}
        <li class="select-all">{value}</li>
      {/each}
    </ul>
    <div class="flex flex-wrap gap-2">
      <CopyButton value={codesText} />
      <Button
        variant="outline"
        size="sm"
        href={`data:text/plain;charset=utf-8,${encodeURIComponent(`hauswart (${username})\n\n${codesText}\n`)}`}
        download="hauswart-recovery-codes.txt"
      >
        <DownloadIcon />{m.account_recovery_download()}
      </Button>
    </div>
    <Dialog.Footer>
      <Button type="button" onclick={closeCodes}>
        {m.account_recovery_done()}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
