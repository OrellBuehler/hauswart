import { mergeConfig } from "vitest/config";
import type { Plugin } from "vite";
import base from "../../vite.config.ts";

const modules = (process.env.GOLDEN_MODULES ?? "").split(",");
const recorder = new URL("./recorder.ts", import.meta.url).pathname;

/** Wraps the exported functions of the named modules, so that every call the tests make is written down with its answer. */
const record: Plugin = {
  name: "golden",
  enforce: "pre",
  transform(code, id) {
    const file = modules.find((m) => id.split("?")[0]!.endsWith("/" + m));
    if (!file) return;
    const names = new Set<string>();
    const out = code
      .replace(
        /^export ((?:async )?function )(\w+)/gm,
        (_, keyword: string, name: string) => {
          names.add(name);
          return keyword + name;
        },
      )
      .replace(
        /^export (const (\w+)(?:: [^=]+)? = (?:async )?(?:<[^(]*>)?\()/gm,
        (_, rest: string, name: string) => {
          names.add(name);
          return rest;
        },
      );
    const wrapped = [...names].map(
      (n) =>
        `const ${n}$golden = __golden(${JSON.stringify(file)}, "${n}", ${n});\nexport { ${n}$golden as ${n} };`,
    );
    return `import { golden as __golden } from ${JSON.stringify(recorder)};\n${out}\n${wrapped.join("\n")}\n`;
  },
};

export default mergeConfig(
  typeof base === "function" ? base({ command: "serve", mode: "test" }) : base,
  // The wrapped modules must not come from, or end up in, the cache of transformed files.
  { plugins: [record], test: { fsModuleCache: false } },
);
