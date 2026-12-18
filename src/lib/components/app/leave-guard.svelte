<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import { m } from "#lib/paraglide/messages.js";

  let { dirty }: { dirty: boolean } = $props();

  let open = $state(false);
  let target: URL | undefined;
  let delta: number | undefined;
  let leaving = false;

  // The page is the form's own: a link, the Back button or a reload asks first. Set `dirty` to false
  // before the form itself navigates (after a save), or it asks about what it just saved.
  beforeNavigate((navigation) => {
    if (navigation.shallow || !dirty || leaving) return;
    navigation.cancel();
    if (navigation.type === "leave" || !navigation.to) return;
    target = navigation.to.url;
    delta = navigation.type === "popstate" ? navigation.delta : undefined;
    open = true;
  });

  afterNavigate(() => {
    leaving = false;
  });

  async function discard() {
    const to = target;
    if (!to) return;
    leaving = true;
    // Back and forward were undone when they were held: go the same steps again instead of adding an entry,
    // so Back afterwards does not return to the form.
    if (delta) {
      history.go(delta);
      return;
    }
    try {
      // eslint-disable-next-line svelte/no-navigation-without-resolve -- the address the person was going to
      await goto(to);
    } finally {
      leaving = false;
    }
  }
</script>

<ConfirmDialog
  bind:open
  closeOnBack={false}
  title={m.form_discard_title()}
  description={m.editor_leave_description()}
  confirmLabel={m.form_discard_confirm()}
  pendingLabel={m.form_discard_confirm()}
  destructive
  onconfirm={discard}
/>
