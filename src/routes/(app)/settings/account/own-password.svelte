<script lang="ts">
  import { PASSWORD_MAX } from "#lib/api/schemas/auth.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { m } from "#lib/paraglide/messages.js";

  let {
    id,
    username,
    value = $bindable(""),
    error,
  }: {
    id: string;
    username: string;
    value?: string;
    error?: string | undefined;
  } = $props();
</script>

<input
  type="text"
  name="username"
  autocomplete="username"
  value={username}
  readonly
  tabindex={-1}
  aria-hidden="true"
  class="sr-only"
/>
<Field
  {id}
  label={m.account_password_current()}
  hint={m.account_2fa_confirm_hint()}
  {error}
>
  {#snippet children({ describedby, invalid })}
    <Input
      {id}
      name="current-password"
      type="password"
      autocomplete="current-password"
      required
      maxlength={PASSWORD_MAX}
      aria-invalid={invalid || undefined}
      aria-describedby={describedby}
      bind:value
    />
  {/snippet}
</Field>
