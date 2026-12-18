<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import {
    USER_LOCALES,
    USER_ROLES,
    type UserLocale,
    type UserRole,
  } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import { api } from "#lib/api/browser.ts";
  import {
    DISPLAY_NAME_MAX,
    PASSWORD_MAX,
    PASSWORD_MIN,
  } from "#lib/api/schemas/auth.ts";
  import type { AdminUser } from "#lib/api/schemas/users.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import * as Select from "#lib/components/ui/select/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { getLocale } from "#lib/paraglide/runtime.js";
  import {
    shareToBps,
    userMore,
    userMoreInvalid,
  } from "#lib/users/form-more.ts";

  let {
    open = $bindable(false),
    user,
    onsaved,
  }: {
    open?: boolean;
    /** The user to edit; undefined creates a new one. */
    user: AdminUser | undefined;
    onsaved: () => void | Promise<void>;
  } = $props();

  const roleNames: Record<UserRole, () => string> = {
    admin: () => m.role_admin(),
    member: () => m.role_member(),
  };
  const localeNames: Record<UserLocale, () => string> = {
    de: () => m.locale_name_de(),
    en: () => m.locale_name_en(),
  };

  let username = $state("");
  let displayName = $state("");
  let role = $state<UserRole>("member");
  let password = $state("");
  let locale = $state<UserLocale>("de");
  let share = $state("");
  let errors = $state<Record<string, string | undefined>>({});
  let moreOpen = $state(false);
  let defaultLocale = $state<UserLocale>("de");
  /** The form as it opened, to tell whether anything was typed. */
  let opened = $state("");
  const snapshot = () =>
    JSON.stringify([username, displayName, role, password, locale, share]);
  const changed = $derived(snapshot() !== opened);

  const editing = $derived(user !== undefined);
  const more = $derived(
    userMore({ share, locale, defaultLocale, creating: !editing }),
  );

  $effect(() => {
    if (!open) return;
    untrack(() => {
      username = "";
      displayName = user?.displayName ?? "";
      role = user?.role ?? "member";
      password = "";
      defaultLocale = getLocale() as UserLocale;
      locale = defaultLocale;
      share = user ? String(user.ownershipBps / 100) : "";
      errors = {};
      moreOpen = false;
      opened = snapshot();
    });
  });

  /** What is wrong with the input, by the request's field names. */
  function check(): Record<string, string | undefined> {
    const found: Record<string, string | undefined> = {};
    if (!editing) {
      const name = username.trim();
      if (name === "") found.username = m.field_required();
      else if (name.length < 3 || name.length > 32)
        found.username = m.auth_username_hint();
      if (password === "") found.password = m.field_required();
      else if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
        found.password = m.auth_password_hint();
    }
    if (displayName.trim() === "") found.displayName = m.field_required();
    if (Number.isNaN(shareToBps(share)))
      found.ownershipBps = m.admin_users_share_invalid();
    return found;
  }

  async function submit(): Promise<string | void> {
    errors = check();
    if (Object.values(errors).some(Boolean)) return m.form_check_fields();
    const bps = shareToBps(share);
    try {
      let name: string;
      if (user) {
        const body = {
          ...(displayName.trim() !== (user.displayName ?? "")
            ? { displayName }
            : {}),
          ...(role !== user.role ? { role } : {}),
          ...(bps !== null && bps !== user.ownershipBps
            ? { ownershipBps: bps }
            : {}),
        };
        if (Object.keys(body).length > 0) {
          await api.call(endpoints.usersUpdate, {
            params: { id: user.id },
            body,
          });
        }
        name = displayName.trim() || user.username;
        toast.success(m.admin_users_saved_toast({ name }));
      } else {
        const result = await api.call(endpoints.usersCreate, {
          body: {
            username,
            displayName,
            password,
            role,
            locale,
            ...(bps !== null ? { ownershipBps: bps } : {}),
          },
        });
        name = result.user.displayName || result.user.username;
        toast.success(m.admin_users_created_toast({ name }));
      }
      await onsaved();
    } catch (err) {
      return apiErrorMessage(
        err,
        editing
          ? { conflict: m.admin_users_error_last_admin() }
          : { conflict: m.admin_users_error_username_taken() },
      );
    }
  }
</script>

<FormDialog
  bind:open
  title={editing ? m.admin_users_edit_title() : m.admin_users_create_title()}
  description={editing
    ? m.admin_users_edit_description({
        name: user?.displayName || user?.username || "",
      })
    : m.admin_users_create_description()}
  submitLabel={editing ? m.common_save() : m.common_create()}
  pendingLabel={editing ? m.common_saving() : m.common_creating()}
  onsubmit={submit}
  dirty={changed}
>
  {#if !editing}
    <Field
      id="user-username"
      label={m.auth_username()}
      hint={m.auth_username_hint()}
      error={errors.username}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="user-username"
          autocomplete="off"
          autocapitalize="none"
          autocorrect="off"
          enterkeyhint="next"
          spellcheck={false}
          maxlength={32}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={username}
        />
      {/snippet}
    </Field>
  {/if}
  <Field
    id="user-display-name"
    label={m.auth_display_name()}
    error={errors.displayName}
  >
    {#snippet children({ describedby, invalid })}
      <Input
        id="user-display-name"
        autocomplete="off"
        enterkeyhint="next"
        maxlength={DISPLAY_NAME_MAX}
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={displayName}
      />
    {/snippet}
  </Field>
  {#if !editing}
    <Field
      id="user-password"
      label={m.admin_users_initial_password()}
      hint={m.auth_password_hint()}
      error={errors.password}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="user-password"
          type="text"
          autocomplete="off"
          autocapitalize="none"
          autocorrect="off"
          enterkeyhint="next"
          spellcheck={false}
          maxlength={PASSWORD_MAX}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={password}
        />
      {/snippet}
    </Field>
  {/if}
  <div class="flex min-w-0 flex-col gap-2">
    <Label for="user-role">{m.admin_users_role()}</Label>
    <Select.Root type="single" bind:value={role}>
      <Select.Trigger id="user-role" class="w-full">
        {roleNames[role]()}
      </Select.Trigger>
      <Select.Content>
        {#each USER_ROLES as option (option)}
          <Select.Item value={option} label={roleNames[option]()} />
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <FormMore
    bind:open={moreOpen}
    filled={more.filled}
    summary={more.summary}
    invalid={userMoreInvalid(errors)}
  >
    {#if !editing}
      <div class="flex min-w-0 flex-col gap-2">
        <Label for="user-locale">{m.admin_users_locale()}</Label>
        <Select.Root type="single" bind:value={locale}>
          <Select.Trigger id="user-locale" class="w-full">
            {localeNames[locale]()}
          </Select.Trigger>
          <Select.Content>
            {#each USER_LOCALES as option (option)}
              <Select.Item value={option} label={localeNames[option]()} />
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}
    <Field
      id="user-share"
      label={m.admin_users_share_label()}
      hint={m.admin_users_share_hint()}
      error={errors.ownershipBps}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="user-share"
          inputmode="decimal"
          enterkeyhint="done"
          autocomplete="off"
          placeholder="50"
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={share}
        />
      {/snippet}
    </Field>
  </FormMore>
</FormDialog>
