---
paths:
  - "docs/*.html"
  - "docs/assets/**"
  - "scripts/site-shots.ts"
  - "scripts/site/**"
  - "src/lib/site.test.ts"
  - "src/lib/api/features.ts"
  - "src/lib/components/app/nav.ts"
  - "CHANGELOG.md"
---

# Website (GitHub Pages)

`docs/` is published at `https://orellbuehler.github.io/hauswart/` by `.github/workflows/pages.yml` with every push to `main`
that changes it. Plain HTML without a build: `index.html` (the product), `privacy.html` and `support.html` (the pages the app
stores link to), `assets/`.

- **When it changes.** A change that people can see or use (a new area, a new feature, a screen that looks different, an integration, a
  permission or something new that an app stores) updates the website in the same pull request, like the changelog. What is not
  worth a sentence there is a decision to say so in the pull request, not something to forget. A release goes through the sections
  of `CHANGELOG.md` once more and only then changes the version.
- **What the test holds** (`src/lib/site.test.ts`): the version in `index.html` and `README.md` is that of `package.json` (the version
  the apps need is written "App-Version" / "app version" and is not compared); every page of the navigation (`nav.ts`) and every name of
  `API_FEATURES` stands in a `data-covers` of the part that describes it; German and English have the same keys; every screenshot exists
  in both languages and none is left over. Never add a name to `data-covers` without the text for it.
- **Texts.** German is in the markup, English in `const EN` of the script, by the key in `data-i18n` (`data-i18n-attr` for attributes). Swiss
  spelling (ss), short sentences, only what the released version can do. "Funktioniert heute" and "Noch nicht oder in Arbeit" are
  part of it: what gets built moves from one list to the other. Say which app has a feature when it is not both.
- **Screenshots** (`docs/assets/shots/<de|en>/<name>-<light|dark>.webp`): `bun run build`, then `bun run site:shots` (about a minute; `--only
<name>` for some). It fills an empty server with `scripts/demo.ts` and `scripts/site/household.ts` (what only the website shows: the demo
  itself is also what the store screenshots are made of, a change there runs that workflow) and never touches another server. A new
  picture is an entry of `SHOTS`. The page takes the picture of the chosen language and of the light or dark theme by itself. It also draws
  `og.png`, the picture of a shared link.
- **Screens of the iPhone app** come from the artifact `store-screenshots-ios` of the workflow "Mobile Store Screenshots": unpack it and run
  `bun run site:shots --only none --ios <folder>`; `APP_SCREENS` names the ones the page uses.
- **Privacy page.** It has to be true for the newest app in the stores: what is stored on the phone, every permission, every place data is
  sent to. English and German say the same, and a change gets a new date in both.
- **By hand:** `python3 -m http.server -d docs`, then 360 px, about 1000 px (the menu becomes a button below) and desktop, light and dark, both languages.
- Nothing is loaded from other hosts, and all data shown is invented (`example.org`).
