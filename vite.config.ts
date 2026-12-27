import adapter from "@sveltejs/adapter-static";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { kitOptions } from "./kit.config.ts";
import { paraglideOptions } from "./paraglide.config.ts";
import { precacheSkip } from "./scripts/service-worker-precache-skip.ts";

export default defineConfig(({ command }) => ({
  plugins: [
    tailwindcss(),
    precacheSkip(),
    sveltekit({ adapter: adapter({ fallback: "index.html" }), ...kitOptions }),
    ...(command === "serve" && !process.env.VITEST
      ? [
          paraglideVitePlugin({
            ...paraglideOptions,
            strategy: [...paraglideOptions.strategy],
          }),
        ]
      : []),
  ],
  // `bun dev`: the Go server next to it answers what is not the app's own.
  server: {
    proxy: Object.fromEntries(
      ["/api", "/g/", "/manifest.webmanifest"].map((path) => [
        path,
        "http://127.0.0.1:3000",
      ]),
    ),
  },
  test: {
    include: [
      "{src,tests,scripts}/**/*.test.ts",
      "mobile/{api-generator,viewer}/**/*.test.ts",
    ],
    environment: "node",
    globalSetup: ["./scripts/vitest-global-setup.ts"],
    setupFiles: ["./scripts/vitest-setup.ts"],
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      include: ["src/lib/**/*.ts"],
      exclude: ["src/lib/components/ui/**", "src/lib/paraglide/**"],
      reporter: ["text", "json-summary"],
    },
  },
}));
