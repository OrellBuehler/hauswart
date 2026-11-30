// The spreadsheet parser of the cost import runs as a process of its own (`bun <file>`), which the SvelteKit server
// build does not bundle. Bundle it on its own (SheetJS and fflate included), next to the server entry.
const result = await Bun.build({
  entrypoints: ["src/lib/server/costs/import/parser.child.ts"],
  outdir: "build/server",
  naming: "cost-import.parser.js",
  target: "bun",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
