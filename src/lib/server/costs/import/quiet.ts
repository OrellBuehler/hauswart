/*
 * Imported first by the parser process (`parser.child.ts`): nothing SheetJS prints may leave the process. It writes a line
 * per unknown BIFF record (1.2 million lines for one 4.6 MiB file) and, on some paths, names and references from the
 * file, which the server must never log. The runner discards the process's stderr as well; only the runner logs, and only
 * event names and codes.
 */
const silent = (): void => undefined;
for (const key of [
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "trace",
  "dir",
  "dirxml",
  "table",
] as const) {
  console[key] = silent;
}
