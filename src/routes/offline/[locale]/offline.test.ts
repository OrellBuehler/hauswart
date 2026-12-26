import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import * as pageOptions from "./+page";
import Page from "./+page.svelte";

const page = (locale: string) =>
  render(Page as never, { props: { data: { locale } } as never });

describe("offline page", () => {
  it("is plain HTML made by the build: nothing may hydrate on the address of the page that failed", () => {
    expect(pageOptions).toMatchObject({
      prerender: true,
      ssr: true,
      csr: false,
    });
    expect(pageOptions.entries()).toEqual([{ locale: "de" }, { locale: "en" }]);
  });

  const { body, head } = page("de");

  it("says what is wrong and offers the way out, in each language", () => {
    expect(head).toContain("<title>Keine Verbindung · hauswart</title>");
    expect(body).toContain("Keine Verbindung");
    expect(body).toContain("Erneut versuchen");
    expect(page("en").head).toContain(
      "<title>No connection · hauswart</title>",
    );
    expect(page("en").body).toContain("Try again");
  });

  it("offers a retry without JavaScript: a link to the page that was asked for", () => {
    expect(body).toMatch(/<a href="\?"[\s\S]*?>Erneut versuchen<\/a>/);
  });

  it("holds no script and no user data", () => {
    expect(body).not.toContain("<script");
    expect(body).not.toMatch(/data-sveltekit/);
  });
});
