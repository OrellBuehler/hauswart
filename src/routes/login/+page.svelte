<script lang="ts">
  import { onMount } from "svelte";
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
  import { expirePushMarker } from "#lib/push/browser.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let username = $state("");
  let password = $state("");
  let pending = $state(false);
  let error = $state<string | undefined>();
  let appCode = $state(false);

  // The QR code for the app, opened with the phone's camera instead.
  onMount(() => (appCode = isAppSignInHash(window.location.hash)));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    pending = true;
    error = undefined;
    try {
      await api.call(endpoints.authLogin, { body: { username, password } });
      expirePushMarker();
      // Full navigation: the server set the account's language cookie.
      window.location.assign(data.redirectTo);
    } catch (err) {
      error = apiErrorMessage(err);
      pending = false;
    }
  }
</script>

<svelte:head>
  <title>{m.auth_login_title()} · {m.app_name()}</title>
</svelte:head>

<AuthCard>
  <Card.Root class="w-full">
    <Card.Header>
      <Card.Title level={1} class="text-xl">{m.auth_login_title()}</Card.Title>
      <Card.Description>{m.auth_login_description()}</Card.Description>
    </Card.Header>
    <Card.Content>
      {#if appCode}
        <Alert.Root class="mb-4">
          <SmartphoneIcon />
          <Alert.Title>{m.auth_app_code_title()}</Alert.Title>
          <Alert.Description>{m.auth_app_code_body()}</Alert.Description>
        </Alert.Root>
      {/if}
      <form method="post" class="flex flex-col gap-4" onsubmit={submit}>
        <FormAlert message={error} />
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
        <Button type="submit" size="lg" disabled={pending} class="w-full">
          {#if pending}
            <LoaderCircleIcon class="animate-spin" />{m.auth_login_pending()}
          {:else}
            {m.auth_login_submit()}
          {/if}
        </Button>
      </form>
    </Card.Content>
  </Card.Root>
</AuthCard>
