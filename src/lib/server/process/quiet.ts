/*
 * Imported first by a child process (`isolated-child.ts`): nothing a library prints (pdf-lib warns about objects it cannot
 * parse) reaches stdout, where the answer goes, or the server's log. The server does not read the child's stderr either.
 */
const silent = () => {};
for (const method of [
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "trace",
] as const) {
  console[method] = silent;
}
