<script lang="ts">
  import { onMount } from "svelte";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import SmartphoneIcon from "@lucide/svelte/icons/smartphone";
  import { isAppSignInHash } from "#lib/auth/app-sign-in.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import { api } from "#lib/api/browser.ts";
  import AuthCard from "#lib/components/app/auth-card.svelte";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import {
    PasskeyPromptError,
    passkeysAvailable,
    signInWithPasskey,
  } from "#lib/passkeys.ts";
  import { expirePushMarker } from "#lib/push/browser.ts";
  import { secondFactorProblem } from "#lib/second-factor.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let username = $state("");
  let password = $state("");
  let code = $state("");
  /** The password was right, now the code of the authenticator app or a recovery code is needed. */
  let codeStep = $state(false);
  let recovery = $state(false);
  let pending = $state<"password" | "passkey" | undefined>();
  let error = $state<string | undefined>();
  let passkeys = $state(false);
  let appCode = $state(false);
  let codeInput = $state<HTMLInputElement | null>(null);

  onMount(() => {
    passkeys = passkeysAvailable();
    // The QR code for the app, opened with the phone's camera instead.
    appCode = isAppSignInHash(window.location.hash);
  });

  $effect(() => codeInput?.focus());

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    pending = "password";
    error = undefined;
    try {
      await api.call(endpoints.authLogin, {
        body: { username, password, ...(codeStep ? { code } : {}) },
      });
      expirePushMarker();
      // Full navigation: the server set the account's language cookie.
      window.location.assign(data.redirectTo);
    } catch (err) {
      const problem = secondFactorProblem(err);
      if (problem === "second_factor_invalid") {
        error = m.auth_code_wrong();
        codeInput?.select();
      } else if (problem) {
        codeStep = true;
      } else {
        error = apiErrorMessage(err);
      }
      pending = undefined;
    }
  }

  async function usePasskey() {
    pending = "passkey";
    error = undefined;
    try {
      await signInWithPasskey(api);
      expirePushMarker();
      window.location.assign(data.redirectTo);
    } catch (err) {
      error =
        err instanceof PasskeyPromptError
          ? m.auth_passkey_failed()
          : apiErrorMessage(err, {
              invalid_credentials: m.auth_passkey_unknown(),
            });
      pending = undefined;
    }
  }

  function switchCode() {
    recovery = !recovery;
    code = "";
    error = undefined;
  }

  function back() {
    codeStep = false;
    recovery = false;
    code = "";
    error = undefined;
  }
</script>

<svelte:head>
  <title>{m.auth_login_title()} · {m.app_name()}</title>
</svelte:head>

{#snippet submitButton()}
  <Button
    type="submit"
    size="lg"
    disabled={pending !== undefined}
    class="w-full"
  >
    {#if pending === "password"}
      <LoaderCircleIcon class="animate-spin" />{m.auth_login_pending()}
    {:else}
      {m.auth_login_submit()}
    {/if}
  </Button>
{/snippet}

<AuthCard>
  <Card.Root class="w-full">
    <Card.Header>
      <Card.Title level={1} class="text-xl">
        {codeStep ? m.auth_code_title() : m.auth_login_title()}
      </Card.Title>
      <Card.Description>
        {#if !codeStep}
          {m.auth_login_description()}
        {:else if recovery}
          {m.auth_recovery_description()}
        {:else}
          {m.auth_code_description()}
        {/if}
      </Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      {#if appCode}
        <Alert.Root>
          <SmartphoneIcon />
          <Alert.Title>{m.auth_app_code_title()}</Alert.Title>
          <Alert.Description>{m.auth_app_code_body()}</Alert.Description>
        </Alert.Root>
      {/if}
      <form method="post" class="flex flex-col gap-4" onsubmit={submit}>
        <FormAlert message={error} />
        {#if codeStep}
          {#key recovery}
            <div class="flex flex-col gap-2">
              <Label for="code">
                {recovery ? m.auth_recovery_label() : m.auth_code_label()}
              </Label>
              <Input
                class="h-10 font-mono"
                id="code"
                name="code"
                inputmode={recovery ? "text" : "numeric"}
                autocomplete={recovery ? "off" : "one-time-code"}
                autocapitalize="none"
                autocorrect="off"
                enterkeyhint="go"
                spellcheck={false}
                required
                maxlength={64}
                bind:ref={codeInput}
                bind:value={code}
              />
            </div>
          {/key}
          {@render submitButton()}
          <div
            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <Button
              type="button"
              variant="link"
              class="h-auto p-0"
              onclick={back}
            >
              {m.nav_back()}
            </Button>
            <Button
              type="button"
              variant="link"
              class="h-auto p-0"
              onclick={switchCode}
            >
              {recovery ? m.auth_code_use_app() : m.auth_code_use_recovery()}
            </Button>
          </div>
        {:else}
          <div class="flex flex-col gap-2">
            <Label for="username">{m.auth_username()}</Label>
            <Input
              class="h-10"
              id="username"
              name="username"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              enterkeyhint="next"
              spellcheck={false}
              required
              bind:value={username}
            />
          </div>
          <div class="flex flex-col gap-2">
            <Label for="password">{m.auth_password()}</Label>
            <Input
              class="h-10"
              id="password"
              name="password"
              type="password"
              autocomplete="current-password"
              enterkeyhint="go"
              required
              bind:value={password}
            />
          </div>
          {@render submitButton()}
        {/if}
      </form>
      {#if passkeys && !codeStep}
        <div
          class="text-muted-foreground before:bg-border after:bg-border flex items-center gap-3 text-xs before:h-px before:flex-1 after:h-px after:flex-1"
        >
          {m.auth_or()}
        </div>
        <Button
          type="button"
          variant="outline"
          size="lg"
          class="w-full"
          disabled={pending !== undefined}
          onclick={usePasskey}
        >
          {#if pending === "passkey"}
            <LoaderCircleIcon class="animate-spin" />{m.auth_passkey_pending()}
          {:else}
            <KeyRoundIcon />{m.auth_passkey_submit()}
          {/if}
        </Button>
      {/if}
    </Card.Content>
  </Card.Root>
</AuthCard>
