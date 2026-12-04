// The PDF process (src/lib/server/files/pdf.child.ts) is started with `bun <file>`, which the SvelteKit server build does
// not bundle. Bundle it on its own (pdf-lib included), next to the server entry.
const result = await Bun.build({
  entrypoints: ["src/lib/server/files/pdf.child.ts"],
  outdir: "build/server",
  naming: "pdf.child.js",
  target: "bun",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
