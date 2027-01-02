---
paths:
  - "src/routes/?app?/**"
  - "src/routes/{login,setup,offline}/**"
  - "internal/web/templates/**"
  - "src/routes/+layout.svelte"
  - "src/lib/components/**"
  - "src/lib/overlays/**"
  - "src/app.css"
---

# Phones and the installed app

- **Shell** (`(app)/+layout.svelte`): below `md` a bottom tab bar (`components/app/bottom-nav.svelte`; tabs in
  `nav.ts` `mobileTabs`: Dashboard, Aufgaben, Kosten, Inventar, the same five with "Mehr" as in both apps; "More" opens the
  sidebar sheet) replaces the hamburger; it hides on `/new` and `/edit`
  routes and while a field that opens the keyboard has focus. `--bottom-nav` (on `:root`, `0px` unless the bar is
  shown) positions everything fixed at the bottom: always write `var(--bottom-nav, 0px)` in `calc()`. The content
  wrapper already pads for the bar plus a floating button, so pages add no bottom padding; floating "new" buttons
  use `components/app/fab.svelte` (without `href` it is a button: the trigger of the dashboard's add menu). The mobile header shows a back arrow on nested routes (`back-target.ts`, a link,
  never `history.back()`), so in-page "back to …" links are `max-md:hidden`. A navigation progress bar and an
  `invalidateAll()` after more than 60 s in the background are part of the shell.
- **Touch sizes come from the primitives**: `ui/*` add `pointer-coarse:` heights (buttons, inputs, select and menu
  items, tabs 40 px; lg 44 px; switch/checkbox hit areas). Do not hand-size plain buttons; avoid hard-coded `h-8` /
  `size-7` on things people tap. Desktop (fine pointer) keeps the compact sizes.
- **Overflow**: a long unbroken word must never widen the page. Grids get a base track (`grid-cols-1`), flex/grid
  children `min-w-0`, label/value lists `minmax(0,1fr)`, titles and values `wrap-anywhere` (`break-words` does not
  lower min-content). Inputs stay `text-base md:text-sm` (iOS zooms on focus below 16 px).
- **Dialogs and sheets** anchor to the top on phones, scroll inside `max-h-[calc(100dvh-2rem)]`, and `FormDialog`
  keeps its footer pinned. The system back gesture closes them (`lib/overlays/`, shallow routing with
  `App.PageState.overlay`); opt out with `closeOnBack={false}` (e.g. a prompt opened from `beforeNavigate`). A dialog
  that navigates afterwards uses `gotoFromOverlay` (`lib/overlays/use-overlay-history.svelte`): it pops the overlay's
  entries first (`popAll`) and navigates from the page below, so Back leads to that page with its own content. Never
  replace an overlay's entry (no `data-sveltekit-replacestate`, no `replaceState` after a pushState): a shallow entry
  shares the router's navigation index with the page below, so Back would change only the address. A click on a link
  inside an overlay gets the same treatment from the `beforeNavigate` in `useOverlayHistory` (cancel, pop, `goto`); a
  plain `goto` from an open overlay leaves its entry behind. `FormDialog`/`ConfirmDialog` give up their entry while
  their action runs. Long forms on pages get a sticky bottom save bar.
- **Information is not hover-only**: anything in `title=` that matters (exact dates, amounts) is also visible on touch.
- **After a dialog, refresh with `invalidateAfterOverlay`** (`lib/overlays/use-overlay-history.svelte.ts`): closing a dialog pops its history
  entry, and the router drops an `invalidateAll()` that is still loading when that popstate arrives, so the page kept the old data. It waits
  for the entry to be gone first (`OverlayHistory.settled`); a dialog that navigates uses `gotoFromOverlay`. Menu items that start
  an action with `onclick` do not disable themselves while it runs: bits-ui checks `disabled` after `onclick`, so the
  item no longer selects, the menu does not close and the page stays locked. Items that use `onSelect` are fine (the
  check comes before it runs).
- **Notes and descriptions** show through `NoteText` (`components/markdown/note-text.svelte`: `html`, `text` as the fallback, `muted`; a
  `prose-hw prose-hw-compact` block (no margin above its first or below its last child, so it sits flush in a dense row), so a Tailwind text colour or size on it loses: use `muted` or the `!` modifier, and never put
  `whitespace-pre-line` on a wrapper). Their textareas carry the shared hint `common_markdown_hint` (a `Field` `hint`, or a
  `text-muted-foreground text-xs` paragraph with `aria-describedby`), without a live preview.

## Lists and detail pages

The same rules hold for the web and both apps.

- **An empty section is one row**: `EmptySection` (`components/app/empty-section.svelte`: title, one quiet line, the add button as
  `children`) instead of a card with an illustration and a paragraph. Android: `SectionEmpty` in an `AddSection`; iOS: one secondary
  `Text` in the section, with an `AddIcon` in the title row of a `CardSection`. A section nobody can fill from there (a description,
  preparations) is left out while it is empty. The big empty state (`empty-state.svelte`, `EmptyState`, `EmptyStateView`) is for a page or list that
  has nothing at all.
- **A field without a value is not shown**: no "Garantie unbekannt", "Notfallseite Nein", "Keine Frist" or "0 Tage Kulanz" on a
  detail page or a row. The filters still offer "unbekannt".
- **Filters sit behind one button** with the number in use: `FilterButton` (`components/app/filter-button.svelte`: `open`, `count`, `controls`) and
  a labelled panel that starts closed; the search field stays outside. `activeFilterCount` per list counts the filters without the search text. Apps:
  `FilterAction` (Android) and `FilterButton` (iOS) in the bar. Docs and insurance have a single choice in the apps and keep it open.
- **"New" is the floating button on phones** (`Fab`, with `href` or `onclick`) and a header button from `md` (`max-md:hidden`), both
  behind `canWrite`.
- **Page intros** (`PageHeader` `description`) are hidden below `md`; `keepDescription` keeps one that the page needs to be understood.
- **One word per task state** everywhere (`statusLabels` on the web, `taskStatusLabel` in the apps). A task that is due with days left says
  "bis 24. Nov. · in 3 Tagen" (`due_until`), because "Fällig" beside "in 3 Tagen" contradicts itself; an estimate keeps its "~". The garage's status
  lines have their own short words (`due_*`). A defect's deadline in a row is prefixed with "Frist".
- **Settings** has ten sections: a dropdown below `md`, the tab row from there.
- **Names for assistive technology**: every select and filter has an `aria-label` or a `Label`; the `aria-label` of a link or button starts with its
  visible text; `Card.Title` is a heading (`level`, 2 by default), so a page goes h1, h2, h3 without a gap.

## Forms

The app has many features; a form must not show them all at once. The same rules hold for the web and both apps.

- **Essentials first**: what the server requires and has no good default, plus the one or two fields people set nearly
  every time (3 to 6). The same essentials in the same order on every client. What decides the meaning of an entry and is changed often is not
  hidden either: the web's cost form shows who paid and how it is split as soon as there is more than one person (the apps still have it in the section).
- **One form per thing.** No short form beside a long one that can do more: the optional fields behind "Weitere Angaben" are the difference. (The apps' quick entry of costs is the exception that is left.)
- **A choice from the household's own things or from more than three fixed values is a dropdown** (`OptionSelect`): a book, a person, a category, the way to split. `Segmented` is
  for two or three short values that change what the form asks for.
- **The rest goes into one section "Weitere Angaben"** below them: `FormMore` (`components/app/form-more.svelte`), `MoreSections` (iOS),
  `MoreFields` (Android). It starts closed, for a new entry and for editing. `filled` counts the fields inside that hold
  something other than their default, `summary` names a default that changes the meaning of the entry (who paid, how it is
  split), and `invalid` (a field inside has an error, also one the server reports) opens it. Nothing typed is lost by closing it.
- A form with five or fewer simple fields has no such section.
- **Closing a changed form asks first** ("Eingaben verwerfen?"), for the forms with "Weitere Angaben" and other forms where
  typing takes a while (small one-step dialogs such as stock or a link need not): `FormDialog` takes `dirty`, a full-page form puts
  `<LeaveGuard {dirty} />` (`components/app/leave-guard.svelte`) once into its markup and sets it to false before its own `goto` after
  saving; dialogs built on `Dialog.Content` directly can use its `holdBack`. A link clicked inside a dialog that holds back
  does not navigate (`OverlayHistory.holdsBack`): the dialog asks, and the link can be clicked again. After "Verwerfen" the guard
  repeats a held Back with `history.go`, so no extra entry leads back to the form.
- **A value from a known set is a picker, never free text.** Currencies are defined in `lib/currencies.ts` and nowhere else: the web picks with
  `CurrencySelect`, the apps get the list as `currencies` of `GET /household` (`HouseholdContext.currencyChoices`, `CurrencyEntry`,
  `CurrencyField`). An entry keeps a code that is not on the list, and the API goes on taking every ISO 4217 code.

## Small rules

- Links in running text get `tap-area` (`app.css`): a 40 px hit area on touch that does not change the line; `Button variant="link"`
  has it built in. Never `inline-flex min-h-10` on an inline link.
- A page is at most `max-w-5xl` wide. One that shows a list beside what it lists goes into `usesFullWidth` (`components/app/nav.ts`): from `md`
  on it gets the whole width without margins and measures its own (`bind:clientWidth`), as `/documents` does.
- Card grids use `grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]`, not `sm:` / `lg:` breakpoints (the sidebar takes 256 px
  from `md`, so a breakpoint says nothing about the room the grid has).
- A plural message has no `=0` case (Paraglide compares the count with the string "0" and skips it; `i18n.test.ts` fails on
  it): give "none" its own key, such as `form_more` next to `form_more_filled`.
