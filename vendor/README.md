# Vendored dependencies

## `xlsx-0.20.3.tgz` (SheetJS Community Edition)

- **What**: the SheetJS spreadsheet reader, used only by the cost import's parser process
  (`src/lib/server/costs/import/`, bundled to `build/server/cost-import.parser.js`).
- **Source**: `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, SheetJS's own distribution. The npm package `xlsx` is
  frozen at 0.18.5 with known advisories: never install it from npm.
- **Version**: 0.20.3.
- **Licence**: Apache License 2.0 (`LICENSE` inside the tarball).
- **sha512** (the integrity `bun.lock` records): `oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==`
- **sha256**: `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`

Whether Bun's own check of the lockfile's integrity protects a local tarball depends on its cache: Bun 1.4.2 with an empty
cache refuses a changed tarball, but with a warm cache it installs the cached original without reading the file, so a
changed file can go unnoticed on a developer's machine (and a check that passed there says nothing about the file). The
hash is therefore checked twice more: by the Dockerfile before each `bun install` (`sha256sum -c`), and by
`src/lib/server/costs/import/vendor.test.ts`, which also compares it with the lockfile.

**Updating**: download the new version from `https://cdn.sheetjs.com/`, read `https://cdn.sheetjs.com/advisories` and the
changelog (the import fences SheetJS in: re-check what `container.ts`, `cfb.ts` and `workbook.ts` say about its readers),
replace the file, point `package.json` at it, run `bun install`, and update both hashes here, in the Dockerfile and in
`vendor.test.ts`. `bun audit`, `trivy fs` and Dependabot do not see this dependency (Dependabot ignores `xlsx`).
