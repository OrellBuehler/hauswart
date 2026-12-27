import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync("src/app.html", "utf8");
const layout = readFileSync("src/routes/+layout.svelte", "utf8");

describe("theme script in app.html", () => {
  const [script] = html.split("<script>")[1]?.split("</script>") ?? [];

  it("is the only inline script of our own: the server lets the scripts of the page in by their hashes", () => {
    expect(script).toBeTruthy();
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(layout).toContain("disableHeadScriptInjection");
  });

  function run(stored: string | null, prefersLight: boolean) {
    const classes = new Set<string>();
    const root = {
      classList: {
        toggle: (name: string, force: boolean) =>
          force ? classes.add(name) : classes.delete(name),
      },
      style: { colorScheme: "" },
    };
    new Function("document", "localStorage", "window", script!)(
      { documentElement: root },
      {
        getItem: (key: string) => (key === "mode-watcher-mode" ? stored : null),
      },
      { matchMedia: () => ({ matches: prefersLight }) },
    );
    return { dark: classes.has("dark"), scheme: root.style.colorScheme };
  }

  it("applies the stored mode before first paint", () => {
    expect(run("dark", true)).toEqual({ dark: true, scheme: "dark" });
    expect(run("light", false)).toEqual({ dark: false, scheme: "light" });
  });

  it("follows the system preference by default", () => {
    expect(run(null, false)).toEqual({ dark: true, scheme: "dark" });
    expect(run(null, true)).toEqual({ dark: false, scheme: "light" });
    expect(run("system", true)).toEqual({ dark: false, scheme: "light" });
  });
});
