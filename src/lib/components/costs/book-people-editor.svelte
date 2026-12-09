<script lang="ts">
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import Segmented from "#lib/components/tasks/segmented.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import {
    addOutside,
    conflictLine,
    householdPeople,
    nameProblem,
    nameProblemText,
    outsideRows,
    ownPeople,
    removePerson,
    renameOutside,
    setArchived,
    toggleMember,
    type BookPeopleDraft,
    type BookPeopleErrors,
    type BookPeopleMode,
    type PeopleConflict,
  } from "#lib/costs/book-people.ts";
  import { COST_BOOK_PARTICIPANT_NAME_MAX } from "#lib/api/schemas/cost-books.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    id,
    draft = $bindable(),
    pending = $bindable(""),
    directory,
    errors,
    conflicts = [],
    entryNote = false,
    canArchive = true,
    onmode,
    onarchiveconflicts,
  }: {
    id: string;
    draft: BookPeopleDraft;
    /** The text in the field for a new person, so the form can refuse to save while it is not added. */
    pending?: string;
    /** The household's members: the ones a group book can take. */
    directory: DirectoryUser[];
    errors: BookPeopleErrors;
    /** The people a 409 said cannot be left out. */
    conflicts?: PeopleConflict[];
    /** The book has entries already and is not a group book yet: say what becoming one means. */
    entryNote?: boolean;
    /** Offers to archive a person: only for a book that is a group book already, where somebody can have entries. */
    canArchive?: boolean;
    /** Runs when the person switches between the household and own people. */
    onmode?: (mode: BookPeopleMode) => void;
    /** Archives the people of a 409 instead of leaving them out. */
    onarchiveconflicts?: () => void;
  } = $props();

  let newError = $state<string | undefined>();

  const modeOptions = $derived([
    { value: "household" as const, label: m.costbook_people_household() },
    { value: "own" as const, label: m.costbook_people_own() },
  ]);
  const own = $derived(draft.mode === "own");
  const outsiders = $derived(outsideRows(draft));
  const shownError = $derived(newError ?? errors.pending);
  const hasArchived = $derived(draft.people.some((p) => p.archived));

  function pickMode(next: BookPeopleMode) {
    draft =
      next === "own" ? ownPeople(draft, directory) : householdPeople(draft);
    onmode?.(next);
  }

  function nameOfMember(userId: string): string {
    return (
      directory.find((user) => user.id === userId)?.displayName ??
      m.cost_person_unknown()
    );
  }

  function nameOfConflict(person: PeopleConflict): string {
    return person.userId !== ""
      ? nameOfMember(person.userId)
      : person.name || m.cost_person_unknown();
  }

  function add() {
    const problem = nameProblem(draft, pending);
    if (problem) {
      newError = nameProblemText(problem);
      return;
    }
    draft = addOutside(draft, pending);
    pending = "";
    newError = undefined;
  }

  function onAddKey(event: KeyboardEvent) {
    // Enter adds the person; it must not save the whole dialog.
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  }

  const iconButton =
    "text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex size-10 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-[3px] pointer-coarse:size-11";
</script>

<fieldset class="flex min-w-0 flex-col gap-3">
  <legend class="mb-1 text-sm leading-none font-medium">
    {m.costbook_people_title()}
  </legend>
  <Segmented
    options={modeOptions}
    value={draft.mode}
    label={m.costbook_people_mode()}
    onchange={pickMode}
  />
  <p class="text-muted-foreground text-xs text-pretty">
    {own ? m.costbook_people_own_hint() : m.costbook_people_household_hint()}
  </p>

  {#if own}
    {#if entryNote}
      <p
        class="bg-muted/50 text-muted-foreground rounded-lg border px-3 py-2 text-xs text-pretty"
      >
        {m.costbook_people_has_entries()}
      </p>
    {/if}

    <div class="flex min-w-0 flex-col gap-1">
      <span class="text-sm font-medium">{m.costbook_people_members()}</span>
      <ul class="flex flex-col">
        {#each directory as user (user.id)}
          {@const row = draft.people.find((p) => p.userId === user.id)}
          <li class="flex min-w-0 items-center gap-1">
            <label
              class="hover:bg-accent/50 flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-1 py-1"
            >
              <Checkbox
                checked={row !== undefined}
                onCheckedChange={() => (draft = toggleMember(draft, user.id))}
              />
              <span class="min-w-0 flex-1 text-sm wrap-anywhere">
                {user.displayName}
                {#if row?.archived}
                  <Badge variant="outline" class="ms-1">
                    {m.cost_person_archived()}
                  </Badge>
                {/if}
              </span>
            </label>
            {#if row && (canArchive || row.archived)}
              <button
                type="button"
                class={iconButton}
                aria-label={row.archived
                  ? m.costbook_people_restore_person({
                      name: user.displayName,
                    })
                  : m.costbook_people_archive_person({
                      name: user.displayName,
                    })}
                title={row.archived
                  ? m.costbook_people_restore_person({
                      name: user.displayName,
                    })
                  : m.costbook_people_archive_person({
                      name: user.displayName,
                    })}
                onclick={() =>
                  (draft = setArchived(draft, row.key, !row.archived))}
              >
                {#if row.archived}
                  <ArchiveRestoreIcon class="size-4" aria-hidden="true" />
                {:else}
                  <ArchiveIcon class="size-4" aria-hidden="true" />
                {/if}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </div>

    <div class="flex min-w-0 flex-col gap-2">
      <span class="text-sm font-medium">{m.costbook_people_outside()}</span>
      {#if outsiders.length === 0}
        <p class="text-muted-foreground text-xs text-pretty">
          {m.costbook_people_outside_empty()}
        </p>
      {:else}
        <ul class="flex flex-col gap-2">
          {#each outsiders as row (row.key)}
            {@const problem = errors.names[row.key]}
            <li class="flex min-w-0 flex-col gap-1">
              <div class="flex min-w-0 items-center gap-1">
                <Input
                  class="h-10 min-w-0 flex-1"
                  autocomplete="off"
                  maxlength={COST_BOOK_PARTICIPANT_NAME_MAX}
                  aria-label={m.costbook_people_name()}
                  aria-invalid={problem ? true : undefined}
                  value={row.name}
                  oninput={(event) =>
                    (draft = renameOutside(
                      draft,
                      row.key,
                      event.currentTarget.value,
                    ))}
                />
                {#if row.archived}
                  <Badge variant="outline">{m.cost_person_archived()}</Badge>
                {/if}
                {#if (canArchive && row.participantId !== "") || row.archived}
                  <button
                    type="button"
                    class={iconButton}
                    aria-label={row.archived
                      ? m.costbook_people_restore_person({ name: row.name })
                      : m.costbook_people_archive_person({ name: row.name })}
                    title={row.archived
                      ? m.costbook_people_restore_person({ name: row.name })
                      : m.costbook_people_archive_person({ name: row.name })}
                    onclick={() =>
                      (draft = setArchived(draft, row.key, !row.archived))}
                  >
                    {#if row.archived}
                      <ArchiveRestoreIcon class="size-4" aria-hidden="true" />
                    {:else}
                      <ArchiveIcon class="size-4" aria-hidden="true" />
                    {/if}
                  </button>
                {/if}
                <button
                  type="button"
                  class={iconButton}
                  aria-label={m.costbook_people_remove_person({
                    name: row.name,
                  })}
                  title={m.costbook_people_remove_person({ name: row.name })}
                  onclick={() => (draft = removePerson(draft, row.key))}
                >
                  <Trash2Icon class="size-4" aria-hidden="true" />
                </button>
              </div>
              {#if problem}
                <p class="text-destructive text-xs text-pretty">{problem}</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      <div class="flex min-w-0 items-start gap-2">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            id={`${id}-add`}
            class="h-10"
            autocomplete="off"
            maxlength={COST_BOOK_PARTICIPANT_NAME_MAX}
            aria-label={m.costbook_people_add_label()}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? `${id}-add-error` : undefined}
            placeholder={m.costbook_people_add_placeholder()}
            bind:value={pending}
            oninput={() => (newError = undefined)}
            onkeydown={onAddKey}
          />
          {#if shownError}
            <p id={`${id}-add-error`} class="text-destructive text-xs">
              {shownError}
            </p>
          {/if}
        </div>
        <Button
          type="button"
          variant="outline"
          class="shrink-0"
          disabled={pending.trim() === ""}
          onclick={add}
        >
          <PlusIcon />{m.costbook_people_add()}
        </Button>
      </div>
    </div>

    {#if hasArchived}
      <p class="text-muted-foreground text-xs text-pretty">
        {m.costbook_people_archived_hint()}
      </p>
    {/if}
    {#if errors.people}
      <p class="text-destructive text-xs text-pretty" role="alert">
        {errors.people}
      </p>
    {/if}
  {/if}

  {#if conflicts.length > 0}
    <div
      class="border-destructive/40 bg-destructive/5 flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm"
      role="alert"
    >
      <p class="text-pretty">{m.costbook_people_conflict()}</p>
      <ul class="list-disc ps-5">
        {#each conflicts as person (person.userId + person.participantId)}
          <li class="wrap-anywhere">
            {conflictLine(person, nameOfConflict)}
          </li>
        {/each}
      </ul>
      {#if onarchiveconflicts}
        <Button
          type="button"
          variant="outline"
          class="self-start"
          onclick={onarchiveconflicts}
        >
          <ArchiveIcon />{m.costbook_people_conflict_archive()}
        </Button>
      {/if}
    </div>
  {/if}
</fieldset>
