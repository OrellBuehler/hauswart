---
paths:
  - "src/routes/?app?/**"
  - "src/routes/{g,login,setup,offline}/**"
  - "src/routes/+layout.svelte"
  - "src/lib/components/**"
  - "src/lib/overlays/**"
  - "src/app.css"
---

# Phones and the installed app

- **Shell** (`(app)/+layout.svelte`): below `md` a bottom tab bar (`components/app/bottom-nav.svelte`; tabs in
  `nav.ts` `mobileTabs`, "More" opens the sidebar sheet) replaces the hamburger; it hides on `/new` and `/edit`
  routes and while a field that opens the keyboard has focus. `--bottom-nav` (on `:root`, `0px` unless the bar is
  shown) positions everything fixed at the bottom: always write `var(--bottom-nav, 0px)` in `calc()`. The content
  wrapper already pads for the bar plus a floating button, so pages add no bottom padding; floating "new" buttons
  use `components/app/fab.svelte`. The mobile header shows a back arrow on nested routes (`back-target.ts`, a link,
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

## Forms

The app has many features; a form must not show them all at once. The same rules hold for the web and both apps.

- **Essentials first**: what the server requires and has no good default, plus the one or two fields people set nearly
  every time (3 to 6). The same essentials in the same order on every client.
- **The rest goes into one section "Weitere Angaben"** below them: `FormMore` (`components/app/form-more.svelte`), `MoreSections` (iOS),
  `MoreFields` (Android). It starts closed, for a new entry and for editing. `filled` counts the fields inside that hold
  something other than their default, `summary` names a default that changes the meaning of the entry (who paid, how it is
  split), and `invalid` (a field inside has an error, also one the server reports) opens it. Nothing typed is lost by closing it.
- A form with five or fewer simple fields has no such section.
- **A value from a known set is a picker, never free text.** Currencies are defined in `lib/currencies.ts` and nowhere else: the web picks with
  `CurrencySelect`, the apps get the list as `currencies` of `GET /household` (`HouseholdContext.currencyChoices`, `CurrencyEntry`,
  `CurrencyField`). An entry keeps a code that is not on the list, and the API goes on taking every ISO 4217 code.
