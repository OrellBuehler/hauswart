import { mergeConfig } from "vitest/config";
import type { Plugin } from "vite";
import base from "../../vite.config.ts";

/** The functions of the spreadsheet parser whose first argument is (or holds) a file, for `record-sheet.ts`. */
const inputs: Record<string, string[]> = {
  "costs/import/parse.ts": ["parseFile"],
  "costs/import/container.ts": ["sniff", "prepareZip"],
  "costs/import/cfb.ts": ["checkCfb"],
  "costs/import/xls.ts": ["rebuildXls"],
  "costs/import/runner.ts": ["parseIsolated"],
  "costs/import/csv-text.ts": ["decodeText", "detectDelimiter", "parseCsv"],
};
const recorder = new URL("./sheet-recorder.ts", import.meta.url).pathname;

const record: Plugin = {
  name: "golden-sheet",
  enforce: "pre",
  transform(code, id) {
    const file = Object.keys(inputs).find((m) =>
      id.split("?")[0]!.endsWith("/" + m),
    );
    if (!file) return;
    let out = code;
    const wrapped = inputs[file]!.map((name) => {
      out = out.replace(
        new RegExp(`^export ((?:async )?function ${name}\\b)`, "m"),
        "$1",
      );
      return `const ${name}$recorded = __record(${name});\nexport { ${name}$recorded as ${name} };`;
    });
    return `import { record as __record } from ${JSON.stringify(recorder)};\n${out}\n${wrapped.join("\n")}\n`;
  },
};

export default mergeConfig(
  typeof base === "function" ? base({ command: "serve", mode: "test" }) : base,
  { plugins: [record], test: { fsModuleCache: false } },
);
